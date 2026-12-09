import crypto from 'node:crypto'
import dns from 'node:dns'
import { EventEmitter } from 'node:events'
import http from 'node:http'
import https from 'node:https'
import request from 'supertest'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app'
import { AppEnv } from '../src/config/env'
import { EndpointModel } from '../src/models/Endpoint'
import { WorkspaceModel } from '../src/models/Workspace'
import { runEndpointCheck } from '../src/services/monitoringService'
import { MonitoringSchedulerAdapter } from '../src/services/schedulerService'
import { clearTestDatabase, startTestMongo, TestMongoInstance } from './helpers/testMongo'

function buildTestApp(overrides: Partial<AppEnv> = {}) {
  const env: AppEnv = {
    nodeEnv: 'test',
    port: 4000,
    frontendOrigins: ['http://localhost:8443'],
    mongodbUri: 'mongodb://127.0.0.1:27017/api_sentinel_test',
    redisUrl: 'redis://127.0.0.1:6379',
    headerEncryptionKey: crypto.randomBytes(32),
    devApiKey: 'test-api-key-12345',
    allowDevApiKeyAuth: false,
    allowInsecureDevAuth: false,
    sessionCookieName: 'api_sentinel_session',
    sessionTtlDays: 7,
    inviteTtlDays: 7,
    workerConcurrency: 2,
    ...overrides,
  }

  const scheduler: MonitoringSchedulerAdapter = {
    async upsertSchedule() {},
    async removeSchedule() {},
    async listSchedules() {
      return []
    },
    async enqueueImmediateCheck() {},
  }

  return createApp({
    env,
    scheduler,
    pingRedis: async () => true,
    dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
  })
}

describe('API auth and validation middleware', () => {
  let mongo: TestMongoInstance

  beforeAll(async () => {
    mongo = await startTestMongo('api_sentinel_routes_test')
  })

  afterAll(async () => {
    await mongo.stop()
  })

  beforeEach(async () => {
    await clearTestDatabase()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  async function registerAndSelectPersonal(app: ReturnType<typeof buildTestApp>) {
    const agent = request.agent(app)
    const regRes = await agent.post('/api/v1/auth/register').send({
      firstName: 'Test',
      lastName: 'Owner',
      email: 'owner@example.com',
      phoneCountry: 'US',
      phone: '415 555 2671',
      password: 'Password123!',
      confirmPassword: 'Password123!',
    })
    expect(regRes.status).toBe(201)
    const personalWsId = regRes.body.workspaces[0].id as string
    const selectRes = await agent.post(`/api/v1/workspaces/${personalWsId}/select`)
    expect(selectRes.status).toBe(200)
    return { agent, workspaceId: personalWsId }
  }

  it('enforces authentication on /api/v1 endpoints and rejects DEV_API_KEY in production', async () => {
    const testApp = buildTestApp({ allowDevApiKeyAuth: true })
    const unauthRes = await request(testApp).get('/api/v1/endpoints')
    expect(unauthRes.status).toBe(401)
    expect(unauthRes.body.error.code).toBe('UNAUTHORIZED')

    const wrongKeyRes = await request(testApp)
      .get('/api/v1/endpoints')
      .set('x-api-key', 'wrong-key')
    expect(wrongKeyRes.status).toBe(401)

    const prodApp = buildTestApp({ nodeEnv: 'production', allowDevApiKeyAuth: false })
    const prodKeyRes = await request(prodApp)
      .get('/api/v1/endpoints')
      .set('x-api-key', 'test-api-key-12345')
      .set('x-workspace-id', '65f000000000000000000001')
    expect(prodKeyRes.status).toBe(401)
  })

  it('rejects invalid endpoint payloads with 400 validation errors when authenticated', async () => {
    const app = buildTestApp()
    const { agent } = await registerAndSelectPersonal(app)

    const badIntervalRes = await agent.post('/api/v1/endpoints').send({
      name: 'Users API',
      url: 'https://api.example.com/v1/users',
      intervalMinutes: 1,
    })
    expect(badIntervalRes.status).toBe(400)
    expect(badIntervalRes.body.error.code).toBe('VALIDATION_ERROR')

    const ssrfRes = await agent.post('/api/v1/endpoints').send({
      name: 'Internal Metadata',
      url: 'http://169.254.169.254/latest/meta-data',
      intervalMinutes: 5,
    })
    expect(ssrfRes.status).toBe(400)
    expect(ssrfRes.body.error.code).toBe('VALIDATION_ERROR')
  })

  it('blocks test-connection to private IP destinations', async () => {
    const app = buildTestApp()
    const { agent } = await registerAndSelectPersonal(app)

    const res = await agent.post('/api/v1/endpoints/test-connection').send({
      url: 'http://127.0.0.1:4000/api/v1/health',
      method: 'GET',
    })
    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('VALIDATION_ERROR')
  })

  it('persists the selected request body format for scheduled endpoint checks', async () => {
    const app = buildTestApp()
    const { agent } = await registerAndSelectPersonal(app)

    const created = await agent.post('/api/v1/endpoints').send({
      name: 'JSON Login API',
      url: 'https://api.example.com/v1/login',
      method: 'POST',
      body: '{"email":"monitor@example.com"}',
      bodyFormat: 'json',
      intervalMinutes: 5,
    })

    expect(created.status).toBe(201)
    expect(created.body.endpoint.bodyFormat).toBe('json')

    const listed = await agent.get('/api/v1/endpoints')
    expect(listed.status).toBe(200)
    expect(listed.body.endpoints[0].bodyFormat).toBe('json')
  })

  it('rejects refresh_token endpoints with SSRF token URLs or missing refresh tokens', async () => {
    const app = buildTestApp()
    const { agent } = await registerAndSelectPersonal(app)

    const ssrfTokenRes = await agent.post('/api/v1/endpoints').send({
      name: 'OAuth Protected API',
      url: 'https://api.example.com/v1/data',
      intervalMinutes: 5,
      auth: {
        mode: 'refresh_token',
        tokenUrl: 'http://169.254.169.254/oauth/token',
        refreshToken: 'rt-123',
      },
    })
    expect(ssrfTokenRes.status).toBe(400)
    expect(ssrfTokenRes.body.error.code).toBe('VALIDATION_ERROR')

    const missingTokenRes = await agent.post('/api/v1/endpoints/test-connection').send({
      url: 'https://api.example.com/v1/data',
      method: 'GET',
      auth: {
        mode: 'refresh_token',
        tokenUrl: 'https://auth.example.com/oauth/token',
        refreshToken: '',
      },
    })
    expect(missingTokenRes.status).toBe(400)
    expect(missingTokenRes.body.error.code).toBe('VALIDATION_ERROR')
  })

  it('persists custom_json refresh protocol encrypted without exposing secrets and preserves oauth2_form default', async () => {
    const app = buildTestApp()
    const { agent } = await registerAndSelectPersonal(app)

    const customRes = await agent.post('/api/v1/endpoints').send({
      name: 'Custom JSON Auth Endpoint',
      url: 'https://api.example.com/v1/protected',
      intervalMinutes: 5,
      auth: {
        mode: 'refresh_token',
        refreshProtocol: 'custom_json',
        tokenUrl: 'https://auth.example.com/api/auth/refresh',
        refreshToken: 'rt-custom-never-expose',
      },
    })
    expect(customRes.status).toBe(201)
    expect(customRes.body.endpoint.auth).toMatchObject({
      mode: 'refresh_token',
      refreshProtocol: 'custom_json',
      tokenUrl: 'https://auth.example.com/api/auth/refresh',
      hasRefreshToken: true,
      hasClientSecret: false,
      status: 'ready',
    })
    expect(JSON.stringify(customRes.body)).not.toContain('rt-custom-never-expose')

    const oauthRes = await agent.post('/api/v1/endpoints').send({
      name: 'Default OAuth Endpoint',
      url: 'https://api.example.com/v1/oauth-protected',
      intervalMinutes: 5,
      auth: {
        mode: 'refresh_token',
        tokenUrl: 'https://auth.example.com/oauth/token',
        refreshToken: 'rt-oauth-never-expose',
        clientId: 'oauth-client',
      },
    })
    expect(oauthRes.status).toBe(201)
    expect(oauthRes.body.endpoint.auth).toMatchObject({
      mode: 'refresh_token',
      refreshProtocol: 'oauth2_form',
      responseMapping: null,
      clientId: 'oauth-client',
      hasRefreshToken: true,
    })
    expect(JSON.stringify(oauthRes.body)).not.toContain('rt-oauth-never-expose')

    // Persist custom responseMapping paths and test-refresh without exposing token values
    const mappedRes = await agent.post('/api/v1/endpoints').send({
      name: 'Direct Mapped Endpoint',
      url: 'https://api.example.com/v1/direct',
      intervalMinutes: 5,
      auth: {
        mode: 'refresh_token',
        refreshProtocol: 'custom_json',
        responseMapping: {
          accessTokenPath: 'data.access_token',
          refreshTokenPath: 'data.refresh_token',
          expiresInPath: 'data.expires_in',
          tokenTypePath: 'data.token_type',
        },
        tokenUrl: 'https://auth.example.com/api/auth/refresh',
        refreshToken: 'rt-mapped-secret',
      },
    })
    expect(mappedRes.status).toBe(201)
    expect(mappedRes.body.endpoint.auth.responseMapping).toEqual({
      accessTokenPath: 'data.access_token',
      refreshTokenPath: 'data.refresh_token',
      expiresInPath: 'data.expires_in',
      tokenTypePath: 'data.token_type',
    })

    vi.spyOn(dns.promises, 'lookup').mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
    ] as never)
    vi.spyOn(https, 'request').mockImplementation((_opts: unknown, cb: unknown) => {
      const req = new EventEmitter() as http.ClientRequest
      req.write = () => true
      req.destroy = () => req
      req.end = () => {
        const res = new EventEmitter() as http.IncomingMessage
        res.statusCode = 200
        res.headers = { 'content-type': 'application/json' }
        ;(cb as (r: http.IncomingMessage) => void)(res)
        res.emit(
          'data',
          Buffer.from(
            JSON.stringify({
              data: {
                access_token: 'mapped-access-secret-val',
                refresh_token: 'mapped-rotated-secret-val',
                expires_in: 1800,
                token_type: 'Bearer',
              },
            }),
          ),
        )
        res.emit('end')
        return req
      }
      return req
    })

    const testRefreshRes = await agent.post('/api/v1/endpoints/test-refresh').send({
      endpointId: mappedRes.body.endpoint.id,
      auth: {
        mode: 'refresh_token',
        refreshProtocol: 'custom_json',
        responseMapping: {
          accessTokenPath: 'data.access_token',
          refreshTokenPath: 'data.refresh_token',
          expiresInPath: 'data.expires_in',
          tokenTypePath: 'data.token_type',
        },
        tokenUrl: 'https://auth.example.com/api/auth/refresh',
        keepExistingRefreshToken: true,
      },
    })
    expect(testRefreshRes.status).toBe(200)
    expect(testRefreshRes.body.result.ok).toBe(true)
    expect(testRefreshRes.body.result.fields).toEqual({
      accessTokenFound: true,
      refreshTokenFound: true,
      expiryFound: true,
      expirySource: 'mapped_path',
      tokenTypeFound: true,
      tokenType: 'Bearer',
    })
    expect(JSON.stringify(testRefreshRes.body)).not.toContain('mapped-access-secret-val')
    expect(JSON.stringify(testRefreshRes.body)).not.toContain('mapped-rotated-secret-val')
    expect(JSON.stringify(testRefreshRes.body)).not.toContain('rt-mapped-secret')
  })

  it('rejects unsupported HTTP methods at endpoint and test-connection routes', async () => {
    const app = buildTestApp()
    const { agent } = await registerAndSelectPersonal(app)

    const badCreateRes = await agent.post('/api/v1/endpoints').send({
      name: 'Trace Endpoint',
      url: 'https://api.example.com/v1/health',
      method: 'TRACE',
      intervalMinutes: 5,
    })
    expect(badCreateRes.status).toBe(400)
    expect(badCreateRes.body.error.code).toBe('VALIDATION_ERROR')

    const badTestRes = await agent.post('/api/v1/endpoints/test-connection').send({
      url: 'https://api.example.com/v1/health',
      method: 'CONNECT',
    })
    expect(badTestRes.status).toBe(400)
    expect(badTestRes.body.error.code).toBe('VALIDATION_ERROR')
  })

  it('supports dev API key compatibility only in non-production with a valid workspace header and never on user routes', async () => {
    const app = buildTestApp({ allowDevApiKeyAuth: true })
    const { workspaceId } = await registerAndSelectPersonal(app)

    const userRouteRes = await request(app)
      .get('/api/v1/workspaces')
      .set('x-api-key', 'test-api-key-12345')
    expect(userRouteRes.status).toBe(401)

    const missingWsRes = await request(app)
      .get('/api/v1/endpoints')
      .set('x-api-key', 'test-api-key-12345')
    expect(missingWsRes.status).toBe(403)
    expect(missingWsRes.body.error.code).toBe('WORKSPACE_REQUIRED')

    const validWs = await WorkspaceModel.findById(workspaceId)
    expect(validWs).not.toBeNull()

    const allowedRes = await request(app)
      .get('/api/v1/endpoints')
      .set('x-api-key', 'test-api-key-12345')
      .set('x-workspace-id', workspaceId)
    expect(allowedRes.status).toBe(200)
    expect(allowedRes.body.endpoints).toEqual([])
  })

  it('persists form-data secrets and files securely, sanitizes paths, masks secrets in API responses, and sends identical payload on scheduled execution', async () => {
    const encryptionKey = crypto.randomBytes(32)
    const app = buildTestApp({ headerEncryptionKey: encryptionKey })
    const { agent } = await registerAndSelectPersonal(app)

    const binaryFile = Buffer.from([0x01, 0x02, 0x7f, 0xfe, 0xff])
    const createRes = await agent.post('/api/v1/endpoints').send({
      name: 'Multipart Upload API',
      url: 'https://api.example.com/v1/upload',
      method: 'POST',
      requestBody: {
        mode: 'form_data',
        formData: [
          { key: 'secret_field', type: 'text', value: 'top-secret-token-value', isSecret: true },
          { key: 'public_field', type: 'text', value: 'hello', isSecret: false },
          {
            key: 'attachment',
            type: 'file',
            fileName: 'C:\\fakepath\\secret-doc.bin',
            contentType: 'application/octet-stream',
            dataBase64: binaryFile.toString('base64'),
            isSecret: true,
          },
        ],
      },
      intervalMinutes: 5,
    })

    expect(createRes.status).toBe(201)
    const endpoint = createRes.body.endpoint
    expect(endpoint.requestBody.mode).toBe('form_data')
    expect(endpoint.requestBody.formData).toHaveLength(3)
    expect(endpoint.requestBody.formData[0]).toMatchObject({
      key: 'secret_field',
      type: 'text',
      isSecret: true,
      hasValue: true,
    })
    expect(endpoint.requestBody.formData[0].value).toBeUndefined()
    expect(endpoint.requestBody.formData[1]).toMatchObject({
      key: 'public_field',
      type: 'text',
      value: 'hello',
      isSecret: false,
      hasValue: true,
    })
    expect(endpoint.requestBody.formData[2]).toMatchObject({
      key: 'attachment',
      type: 'file',
      fileName: 'secret-doc.bin',
      sizeBytes: binaryFile.byteLength,
      isSecret: true,
      hasValue: true,
    })
    expect(JSON.stringify(createRes.body)).not.toContain('top-secret-token-value')
    expect(JSON.stringify(createRes.body)).not.toContain('fakepath')
    expect(JSON.stringify(createRes.body)).not.toContain(binaryFile.toString('base64'))

    // Verify encrypted at rest in MongoDB
    const rawDoc = await EndpointModel.findById(endpoint.id).lean()
    expect(rawDoc?.requestBody?.formData?.[0]?.encryptedValue).toMatch(/^v1:/)
    expect(rawDoc?.requestBody?.formData?.[2]?.fileName).toBe('secret-doc.bin')
    expect(rawDoc?.requestBody?.formData?.[2]?.encryptedData).toMatch(/^v1:/)

    // Mock DNS + HTTPS transport to verify both testConnection (with keepExisting) and scheduled runEndpointCheck
    vi.spyOn(dns.promises, 'lookup').mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
    ] as never)

    const captured: Array<{ headers: Record<string, string>; body: Buffer }> = []
    vi.spyOn(https, 'request').mockImplementation((opts: unknown, cb: unknown) => {
      const options = opts as http.RequestOptions
      const headers: Record<string, string> = {}
      for (const [k, v] of Object.entries((options.headers ?? {}) as Record<string, unknown>)) {
        headers[k.toLowerCase()] = String(v)
      }
      const chunks: Buffer[] = []
      const req = new EventEmitter() as http.ClientRequest
      req.write = (chunk: unknown) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'))
        return true
      }
      req.destroy = () => req
      req.end = () => {
        captured.push({ headers, body: Buffer.concat(chunks) })
        const res = new EventEmitter() as http.IncomingMessage
        res.statusCode = 200
        res.headers = {}
        ;(cb as (r: http.IncomingMessage) => void)(res)
        res.emit('end')
        return req
      }
      return req
    })

    // Test connection reusing saved secret & file via keepExisting
    const testRes = await agent.post('/api/v1/endpoints/test-connection').send({
      endpointId: endpoint.id,
      url: 'https://api.example.com/v1/upload',
      method: 'POST',
      headers: [],
      requestBody: {
        mode: 'form_data',
        formData: [
          {
            id: endpoint.requestBody.formData[0].id,
            key: 'secret_field',
            type: 'text',
            isSecret: true,
            keepExisting: true,
          },
          {
            id: endpoint.requestBody.formData[1].id,
            key: 'public_field',
            type: 'text',
            value: 'hello',
          },
          {
            id: endpoint.requestBody.formData[2].id,
            key: 'attachment',
            type: 'file',
            fileName: 'secret-doc.bin',
            contentType: 'application/octet-stream',
            isSecret: true,
            keepExisting: true,
          },
        ],
      },
      expectedStatusCode: 200,
      timeoutMs: 5000,
      responseTimeThresholdMs: 1000,
    })
    expect(testRes.status).toBe(200)
    expect(testRes.body.result.outcome).toBe('operational')

    // Scheduled check execution sends identical content with a fresh boundary
    const schedRes = await runEndpointCheck(endpoint.id, encryptionKey)
    expect(schedRes).toEqual({ skipped: false, outcome: 'operational' })

    expect(captured).toHaveLength(2)
    for (const item of captured) {
      expect(item.headers['content-type']).toMatch(/^multipart\/form-data; boundary=----APISentinelBoundary/)
      const boundary = item.headers['content-type'].split('boundary=')[1]!
      expect(item.body.includes(Buffer.from(`--${boundary}\r\n`))).toBe(true)
      expect(item.body.includes(Buffer.from('top-secret-token-value'))).toBe(true)
      expect(item.body.includes(Buffer.from('filename="secret-doc.bin"'))).toBe(true)
      expect(item.body.includes(binaryFile)).toBe(true)
    }
    expect(captured[0].headers['content-type']).not.toBe(captured[1].headers['content-type'])
  })

  it('persists binary and secret urlencoded payloads across updates and preserves legacy endpoint configs', async () => {
    const encryptionKey = crypto.randomBytes(32)
    const app = buildTestApp({ headerEncryptionKey: encryptionKey })
    const { agent, workspaceId } = await registerAndSelectPersonal(app)

    // 1. Secret urlencoded payload persists and survives PATCH with keepExisting
    const ueCreate = await agent.post('/api/v1/endpoints').send({
      name: 'OAuth Token Check',
      url: 'https://api.example.com/oauth/token',
      method: 'POST',
      requestBody: {
        mode: 'urlencoded',
        urlencoded: [
          { key: 'grant_type', value: 'client_credentials', isSecret: false },
          { key: 'client_secret', value: 'super-secret-val', isSecret: true },
        ],
      },
      intervalMinutes: 10,
    })
    expect(ueCreate.status).toBe(201)
    const ueId = ueCreate.body.endpoint.id as string
    expect(ueCreate.body.endpoint.requestBody.urlencoded[1].value).toBeUndefined()
    expect(ueCreate.body.endpoint.requestBody.urlencoded[1].hasValue).toBe(true)

    const uePatch = await agent.patch(`/api/v1/endpoints/${ueId}`).send({
      name: 'OAuth Token Check Updated',
      requestBody: {
        mode: 'urlencoded',
        urlencoded: [
          {
            id: ueCreate.body.endpoint.requestBody.urlencoded[0].id,
            key: 'grant_type',
            value: 'client_credentials',
          },
          {
            id: ueCreate.body.endpoint.requestBody.urlencoded[1].id,
            key: 'client_secret',
            isSecret: true,
            keepExisting: true,
          },
        ],
      },
    })
    expect(uePatch.status).toBe(200)

    // 2. Legacy endpoint document without requestBody field serializes cleanly and executes identically
    const legacyDoc = await EndpointModel.create({
      workspaceId,
      name: 'Legacy Form Endpoint',
      url: 'https://api.example.com/legacy',
      method: 'POST',
      headers: [],
      auth: { mode: 'none' },
      body: 'name=Alex%20Smith&mode=legacy',
      bodyFormat: 'urlencoded',
      expectedStatusCode: 200,
      timeoutMs: 10000,
      responseTimeThresholdMs: 1000,
      intervalMinutes: 5,
      enabled: true,
    })

    const legacyGet = await agent.get(`/api/v1/endpoints/${legacyDoc._id}`)
    expect(legacyGet.status).toBe(200)
    expect(legacyGet.body.endpoint.requestBody).toMatchObject({
      mode: 'urlencoded',
      urlencoded: [
        { key: 'name', value: 'Alex Smith', isSecret: false, hasValue: true },
        { key: 'mode', value: 'legacy', isSecret: false, hasValue: true },
      ],
    })

    vi.spyOn(dns.promises, 'lookup').mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
    ] as never)
    const captured: Array<{ headers: Record<string, string>; body: string }> = []
    vi.spyOn(https, 'request').mockImplementation((opts: unknown, cb: unknown) => {
      const options = opts as http.RequestOptions
      const headers: Record<string, string> = {}
      for (const [k, v] of Object.entries((options.headers ?? {}) as Record<string, unknown>)) {
        headers[k.toLowerCase()] = String(v)
      }
      let body = ''
      const req = new EventEmitter() as http.ClientRequest
      req.write = (chunk: unknown) => {
        body += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
        return true
      }
      req.destroy = () => req
      req.end = () => {
        captured.push({ headers, body })
        const res = new EventEmitter() as http.IncomingMessage
        res.statusCode = 200
        res.headers = {}
        ;(cb as (r: http.IncomingMessage) => void)(res)
        res.emit('end')
        return req
      }
      return req
    })

    await runEndpointCheck(ueId, encryptionKey)
    await runEndpointCheck(String(legacyDoc._id), encryptionKey)

    expect(captured[0].body).toBe('grant_type=client_credentials&client_secret=super-secret-val')
    expect(captured[0].headers['content-type']).toBe('application/x-www-form-urlencoded')
    expect(captured[1].body).toBe('name=Alex%20Smith&mode=legacy')
    expect(captured[1].headers['content-type']).toBe('application/x-www-form-urlencoded')
  })

  it('rejects conflicting form-data Content-Type headers and oversized payloads at the API boundary', async () => {
    const app = buildTestApp()
    const { agent } = await registerAndSelectPersonal(app)

    const boundaryConflict = await agent.post('/api/v1/endpoints').send({
      name: 'Conflicting Boundary',
      url: 'https://api.example.com/v1/upload',
      method: 'POST',
      headers: [{ name: 'Content-Type', value: 'multipart/form-data; boundary=abc' }],
      requestBody: {
        mode: 'form_data',
        formData: [{ key: 'field', type: 'text', value: 'value' }],
      },
      intervalMinutes: 5,
    })
    expect(boundaryConflict.status).toBe(400)
    expect(boundaryConflict.body.error.code).toBe('VALIDATION_ERROR')

    const tooBig = await agent.post('/api/v1/endpoints').send({
      name: 'Oversized Binary',
      url: 'https://api.example.com/v1/bin',
      method: 'POST',
      requestBody: {
        mode: 'binary',
        binary: {
          fileName: 'huge.bin',
          contentType: 'application/octet-stream',
          dataBase64: Buffer.alloc(65537, 0x41).toString('base64'),
        },
      },
      intervalMinutes: 5,
    })
    expect(tooBig.status).toBe(400)
    expect(tooBig.body.error.code).toBe('VALIDATION_ERROR')
  })
})
