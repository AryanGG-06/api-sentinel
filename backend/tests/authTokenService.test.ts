import crypto from 'node:crypto'
import dns from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EndpointDocument, EndpointModel } from '../src/models/Endpoint'
import { AuthCredentialDocument, AuthCredentialModel } from '../src/models/AuthCredential'
import {
  AuthTokenService,
  CredentialRecord,
  CredentialRepository,
  DistributedLockAdapter,
  ReauthorizationRequiredError,
  TransientTokenRefreshError,
  executeTokenRefreshRequest,
  extractSafeJsonPropertyNames,
  getValueAtDotPath,
  parseJwtExpiryHint,
} from '../src/services/authTokenService'
import { runEndpointCheck } from '../src/services/monitoringService'
import { serializeEndpoint } from '../src/services/endpointSerializer'
import { applyIncidentTransition, IncidentRepository } from '../src/services/incidentService'
import { decryptSecret, encryptSecret } from '../src/utils/crypto'
import { logger, redactSecrets } from '../src/utils/logger'
import { createEndpointSchema, updateEndpointSchema } from '../src/validators/endpointValidator'

function createInMemoryCredentialRepo(initial: CredentialRecord): {
  repo: CredentialRepository
  getRecord: () => CredentialRecord
} {
  let state: CredentialRecord = { ...initial }

  const repo: CredentialRepository = {
    async findById(credentialId) {
      return state.id === credentialId ? { ...state } : null
    },
    async setStatusRefreshing(credentialId, expectedVersion) {
      if (state.id !== credentialId || state.tokenVersion !== expectedVersion || state.status !== 'ready') {
        return false
      }
      state = { ...state, status: 'refreshing' }
      return true
    },
    async commitRefreshSuccess(params) {
      if (state.id !== params.credentialId || state.tokenVersion !== params.expectedVersion) {
        return null
      }
      state = {
        ...state,
        encryptedAccessToken: params.encryptedAccessToken,
        accessTokenExpiresAt: params.accessTokenExpiresAt,
        accessTokenTtlMs: params.accessTokenTtlMs,
        encryptedRefreshToken: params.encryptedRefreshToken,
        refreshTokenExpiresAt:
          params.refreshTokenExpiresAt !== undefined
            ? params.refreshTokenExpiresAt
            : state.refreshTokenExpiresAt,
        status: 'ready',
        lastRefreshedAt: params.refreshedAt,
        lastError: null,
        lastErrorType: null,
        tokenVersion: state.tokenVersion + 1,
      }
      return { ...state }
    },
    async markTransientFailure(params) {
      if (state.id === params.credentialId && state.tokenVersion === params.expectedVersion) {
        state = {
          ...state,
          status: 'ready',
          lastError: params.error,
          lastErrorType: 'transient',
        }
      }
    },
    async markReauthorizationRequired(params) {
      if (state.id === params.credentialId && state.tokenVersion === params.expectedVersion) {
        state = {
          ...state,
          status: 'reauthorization_required',
          lastError: params.error,
          lastErrorType: 'permanent',
          encryptedAccessToken: null,
          accessTokenExpiresAt: null,
          accessTokenTtlMs: null,
        }
      }
    },
  }

  return {
    repo,
    getRecord: () => ({ ...state }),
  }
}

function createInMemoryLockAdapter(): DistributedLockAdapter {
  const held = new Map<string, string>()
  return {
    async acquire(key) {
      if (held.has(key)) return null
      const token = crypto.randomUUID()
      held.set(key, token)
      return async () => {
        if (held.get(key) === token) {
          held.delete(key)
        }
      }
    },
  }
}

describe('AuthTokenService', () => {
  const key = crypto.randomBytes(32)

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('acquires an access token, reuses it while valid, and refreshes near expiry', async () => {
    let nowMs = Date.parse('2026-12-05T10:00:00Z')
    const { repo, getRecord } = createInMemoryCredentialRepo({
      id: 'cred-1',
      refreshProtocol: 'oauth2_form',
      responseMapping: null,
      tokenUrl: 'https://auth.example.com/oauth/token',
      clientId: 'sentinel-client',
      encryptedClientSecret: encryptSecret('client-secret-xyz', key),
      encryptedRefreshToken: encryptSecret('rt-initial', key),
      encryptedAccessToken: null,
      tokenType: null,
      accessTokenExpiresAt: null,
      accessTokenTtlMs: null,
      refreshTokenExpiresAt: null,
      status: 'ready',
      lastRefreshedAt: null,
      lastError: null,
      lastErrorType: null,
      tokenVersion: 0,
    })

    let transportCalls = 0
    const service = new AuthTokenService(key, {
      repo,
      nowFn: () => nowMs,
      sleepFn: async () => {},
      refreshBufferMs: 30_000,
      transport: async (input) => {
        transportCalls += 1
        expect(input.tokenUrl).toBe('https://auth.example.com/oauth/token')
        expect(input.clientId).toBe('sentinel-client')
        expect(input.clientSecret).toBe('client-secret-xyz')
        if (transportCalls === 1) {
          expect(input.refreshToken).toBe('rt-initial')
          return {
            accessToken: 'at-1',
            refreshToken: 'rt-rotated-1',
            expiresInSeconds: 300,
          }
        }
        expect(input.refreshToken).toBe('rt-rotated-1')
        return {
          accessToken: 'at-2',
          refreshToken: 'rt-rotated-2',
          expiresInSeconds: 300,
        }
      },
    })

    // 1. Initial check acquires access token and persists rotated refresh token
    const first = await service.getAccessTokenForCredential('cred-1')
    expect(first).toEqual({ accessToken: 'at-1', usedCachedToken: false })
    expect(transportCalls).toBe(1)
    expect(decryptSecret(getRecord().encryptedRefreshToken, key)).toBe('rt-rotated-1')

    // 2. Check at +120s (180s remaining > 30s leeway) reuses cached access token
    nowMs += 120_000
    const second = await service.getAccessTokenForCredential('cred-1')
    expect(second).toEqual({ accessToken: 'at-1', usedCachedToken: true })
    expect(transportCalls).toBe(1)

    // 3. Check at +275s (25s remaining <= 30s leeway) refreshes using rotated refresh token
    nowMs += 155_000
    const third = await service.getAccessTokenForCredential('cred-1')
    expect(third).toEqual({ accessToken: 'at-2', usedCachedToken: false })
    expect(transportCalls).toBe(2)
    expect(decryptSecret(getRecord().encryptedRefreshToken, key)).toBe('rt-rotated-2')
  })

  it('persists rotated refresh tokens atomically and rejects stale version overwrites', async () => {
    const { repo, getRecord } = createInMemoryCredentialRepo({
      id: 'cred-atomic',
      refreshProtocol: 'oauth2_form',
      responseMapping: null,
      tokenUrl: 'https://auth.example.com/oauth/token',
      clientId: '',
      encryptedClientSecret: null,
      encryptedRefreshToken: encryptSecret('rt-v0', key),
      encryptedAccessToken: null,
      tokenType: null,
      accessTokenExpiresAt: null,
      accessTokenTtlMs: null,
      refreshTokenExpiresAt: null,
      status: 'ready',
      lastRefreshedAt: null,
      lastError: null,
      lastErrorType: null,
      tokenVersion: 0,
    })

    const firstCommit = await repo.commitRefreshSuccess({
      credentialId: 'cred-atomic',
      expectedVersion: 0,
      encryptedAccessToken: encryptSecret('at-v1', key),
      accessTokenExpiresAt: new Date(Date.now() + 300_000),
      accessTokenTtlMs: 300_000,
      encryptedRefreshToken: encryptSecret('rt-v1', key),
      refreshedAt: new Date(),
    })
    expect(firstCommit?.tokenVersion).toBe(1)

    // Stale writer attempting to commit against expectedVersion=0 cannot overwrite rt-v1
    const staleCommit = await repo.commitRefreshSuccess({
      credentialId: 'cred-atomic',
      expectedVersion: 0,
      encryptedAccessToken: encryptSecret('at-stale', key),
      accessTokenExpiresAt: new Date(Date.now() + 300_000),
      accessTokenTtlMs: 300_000,
      encryptedRefreshToken: encryptSecret('rt-stale', key),
      refreshedAt: new Date(),
    })
    expect(staleCommit).toBeNull()
    expect(decryptSecret(getRecord().encryptedRefreshToken, key)).toBe('rt-v1')
  })

  it('prevents concurrent checks across workers from racing refreshes on one shared credential', async () => {
    const nowMs = Date.parse('2026-12-05T10:00:00Z')
    const { repo, getRecord } = createInMemoryCredentialRepo({
      id: 'cred-shared',
      refreshProtocol: 'oauth2_form',
      responseMapping: null,
      tokenUrl: 'https://auth.example.com/oauth/token',
      clientId: '',
      encryptedClientSecret: null,
      encryptedRefreshToken: encryptSecret('rt-0', key),
      encryptedAccessToken: null,
      tokenType: null,
      accessTokenExpiresAt: null,
      accessTokenTtlMs: null,
      refreshTokenExpiresAt: null,
      status: 'ready',
      lastRefreshedAt: null,
      lastError: null,
      lastErrorType: null,
      tokenVersion: 0,
    })
    const sharedLock = createInMemoryLockAdapter()

    let refreshCount = 0
    const transport = async (input: { refreshToken: string }) => {
      refreshCount += 1
      expect(input.refreshToken).toBe('rt-0')
      await new Promise((r) => setTimeout(r, 25))
      return {
        accessToken: 'at-shared-fresh',
        refreshToken: 'rt-1-rotated',
        expiresInSeconds: 300,
      }
    }

    // Two separate AuthTokenService instances simulating 2 worker processes sharing Redis + MongoDB
    const workerA = new AuthTokenService(key, {
      repo,
      lockAdapter: sharedLock,
      nowFn: () => nowMs,
      sleepFn: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 10))),
      transport,
    })
    const workerB = new AuthTokenService(key, {
      repo,
      lockAdapter: sharedLock,
      nowFn: () => nowMs,
      sleepFn: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 10))),
      transport,
    })

    const results = await Promise.all([
      workerA.getAccessTokenForCredential('cred-shared'),
      workerA.getAccessTokenForCredential('cred-shared'),
      workerB.getAccessTokenForCredential('cred-shared'),
      workerB.getAccessTokenForCredential('cred-shared'),
      workerA.getAccessTokenForCredential('cred-shared'),
    ])

    expect(refreshCount).toBe(1)
    expect(results.every((r) => r.accessToken === 'at-shared-fresh')).toBe(true)
    expect(decryptSecret(getRecord().encryptedRefreshToken, key)).toBe('rt-1-rotated')
  })

  it('respects absolute refresh_token_expires_at without extending it locally and requires reauthorization', async () => {
    let nowMs = Date.parse('2026-12-05T10:00:00Z')
    const absoluteExpiry = new Date('2026-12-05T10:10:00Z')
    const { repo, getRecord } = createInMemoryCredentialRepo({
      id: 'cred-abs',
      refreshProtocol: 'oauth2_form',
      responseMapping: null,
      tokenUrl: 'https://auth.example.com/oauth/token',
      clientId: '',
      encryptedClientSecret: null,
      encryptedRefreshToken: encryptSecret('rt-0', key),
      encryptedAccessToken: null,
      tokenType: null,
      accessTokenExpiresAt: null,
      accessTokenTtlMs: null,
      refreshTokenExpiresAt: absoluteExpiry,
      status: 'ready',
      lastRefreshedAt: null,
      lastError: null,
      lastErrorType: null,
      tokenVersion: 0,
    })

    let transportCalls = 0
    const service = new AuthTokenService(key, {
      repo,
      nowFn: () => nowMs,
      sleepFn: async () => {},
      transport: async () => {
        transportCalls += 1
        // Provider omits refresh_token_expires_at on refresh -> absolute expiry must NOT be extended locally
        return {
          accessToken: 'at-1',
          refreshToken: 'rt-1',
          expiresInSeconds: 900,
        }
      },
    })

    await service.getAccessTokenForCredential('cred-abs')
    expect(transportCalls).toBe(1)
    expect(getRecord().refreshTokenExpiresAt?.toISOString()).toBe(absoluteExpiry.toISOString())

    // Advance past absolute refresh_token_expires_at
    nowMs = Date.parse('2026-12-05T10:10:01Z')
    await expect(service.getAccessTokenForCredential('cred-abs')).rejects.toBeInstanceOf(
      ReauthorizationRequiredError,
    )
    expect(transportCalls).toBe(1)
    expect(getRecord().status).toBe('reauthorization_required')
  })

  it('requires reauthorization on permanent invalid_grant and retries safely on transient 429/5xx without discarding token', async () => {
    const nowMs = Date.parse('2026-12-05T10:00:00Z')

    // Case A: Transient 503 twice, then succeeds on 3rd attempt
    const transientCase = createInMemoryCredentialRepo({
      id: 'cred-transient',
      refreshProtocol: 'oauth2_form',
      responseMapping: null,
      tokenUrl: 'https://auth.example.com/oauth/token',
      clientId: '',
      encryptedClientSecret: null,
      encryptedRefreshToken: encryptSecret('rt-keep-me', key),
      encryptedAccessToken: null,
      tokenType: null,
      accessTokenExpiresAt: null,
      accessTokenTtlMs: null,
      refreshTokenExpiresAt: null,
      status: 'ready',
      lastRefreshedAt: null,
      lastError: null,
      lastErrorType: null,
      tokenVersion: 0,
    })

    let attempts = 0
    const transientService = new AuthTokenService(key, {
      repo: transientCase.repo,
      nowFn: () => nowMs,
      sleepFn: async () => {},
      transientRetryDelaysMs: [10, 20],
      transport: async (input) => {
        attempts += 1
        expect(input.refreshToken).toBe('rt-keep-me')
        if (attempts < 3) {
          throw new TransientTokenRefreshError('Token endpoint temporarily unavailable (HTTP 503)')
        }
        return {
          accessToken: 'at-recovered',
          refreshToken: 'rt-rotated-after-503',
          expiresInSeconds: 300,
        }
      },
    })

    const recovered = await transientService.getAccessTokenForCredential('cred-transient')
    expect(recovered.accessToken).toBe('at-recovered')
    expect(attempts).toBe(3)
    expect(transientCase.getRecord().status).toBe('ready')

    // Case B: Persistent 429 exhausts bounded retries, keeps refresh token & status='ready'
    const rateLimitedCase = createInMemoryCredentialRepo({
      id: 'cred-429',
      refreshProtocol: 'oauth2_form',
      responseMapping: null,
      tokenUrl: 'https://auth.example.com/oauth/token',
      clientId: '',
      encryptedClientSecret: null,
      encryptedRefreshToken: encryptSecret('rt-still-valid', key),
      encryptedAccessToken: null,
      tokenType: null,
      accessTokenExpiresAt: null,
      accessTokenTtlMs: null,
      refreshTokenExpiresAt: null,
      status: 'ready',
      lastRefreshedAt: null,
      lastError: null,
      lastErrorType: null,
      tokenVersion: 0,
    })

    const rateLimitedService = new AuthTokenService(key, {
      repo: rateLimitedCase.repo,
      nowFn: () => nowMs,
      sleepFn: async () => {},
      transientRetryDelaysMs: [5],
      transport: async () => {
        throw new TransientTokenRefreshError('Token endpoint temporarily unavailable (HTTP 429)')
      },
    })

    await expect(rateLimitedService.getAccessTokenForCredential('cred-429')).rejects.toBeInstanceOf(
      TransientTokenRefreshError,
    )
    expect(rateLimitedCase.getRecord().status).toBe('ready')
    expect(decryptSecret(rateLimitedCase.getRecord().encryptedRefreshToken, key)).toBe('rt-still-valid')

    // Case C: Permanent invalid_grant transitions to reauthorization_required and stops future refresh calls
    const permanentCase = createInMemoryCredentialRepo({
      id: 'cred-perm',
      refreshProtocol: 'oauth2_form',
      responseMapping: null,
      tokenUrl: 'https://auth.example.com/oauth/token',
      clientId: '',
      encryptedClientSecret: null,
      encryptedRefreshToken: encryptSecret('rt-revoked', key),
      encryptedAccessToken: null,
      tokenType: null,
      accessTokenExpiresAt: null,
      accessTokenTtlMs: null,
      refreshTokenExpiresAt: null,
      status: 'ready',
      lastRefreshedAt: null,
      lastError: null,
      lastErrorType: null,
      tokenVersion: 0,
    })

    let permCalls = 0
    const permService = new AuthTokenService(key, {
      repo: permanentCase.repo,
      nowFn: () => nowMs,
      sleepFn: async () => {},
      transport: async () => {
        permCalls += 1
        throw new ReauthorizationRequiredError('Token refresh rejected (invalid_grant)', 'auth')
      },
    })

    await expect(permService.getAccessTokenForCredential('cred-perm')).rejects.toBeInstanceOf(
      ReauthorizationRequiredError,
    )
    expect(permanentCase.getRecord().status).toBe('reauthorization_required')
    expect(permCalls).toBe(1)

    // Subsequent attempt stops immediately without calling transport
    await expect(permService.getAccessTokenForCredential('cred-perm')).rejects.toBeInstanceOf(
      ReauthorizationRequiredError,
    )
    expect(permCalls).toBe(1)
  })
})

describe('Token endpoint SSRF, protocol validation, and secret redaction', () => {
  const key = crypto.randomBytes(32)

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('blocks SSRF targets, private DNS resolutions, and cross-origin redirects on the token endpoint', async () => {
    await expect(
      executeTokenRefreshRequest({
        tokenUrl: 'http://127.0.0.1:8080/oauth/token',
        refreshToken: 'rt-secret',
      }),
    ).rejects.toMatchObject({
      name: 'ReauthorizationRequiredError',
      errorCategory: 'config',
    })

    await expect(
      executeTokenRefreshRequest(
        {
          tokenUrl: 'https://auth.example.com/oauth/token',
          refreshToken: 'rt-secret',
        },
        {
          dnsLookup: async () => [{ address: '169.254.169.254', family: 4 }],
        },
      ),
    ).rejects.toMatchObject({
      name: 'ReauthorizationRequiredError',
      errorCategory: 'config',
    })

    // Mock HTTP request returning a 307 redirect to a private metadata URL
    vi.spyOn(http, 'request').mockImplementation((_opts: unknown, cb: unknown) => {
      const req = new EventEmitter() as http.ClientRequest
      req.write = () => true
      req.destroy = () => req
      req.end = () => {
        const res = new EventEmitter() as http.IncomingMessage
        res.statusCode = 307
        res.headers = { location: 'http://169.254.169.254/latest/meta-data' }
        ;(cb as (r: http.IncomingMessage) => void)(res)
        res.emit('end')
        return req
      }
      return req
    })

    await expect(
      executeTokenRefreshRequest(
        {
          tokenUrl: 'http://auth.example.com/oauth/token',
          refreshToken: 'rt-secret',
        },
        {
          dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
        },
      ),
    ).rejects.toMatchObject({
      name: 'ReauthorizationRequiredError',
      errorCategory: 'config',
    })
  })

  it('sends application/x-www-form-urlencoded POST and parses valid OAuth response', async () => {
    let capturedBody = ''
    let capturedHeaders: Record<string, unknown> = {}

    vi.spyOn(http, 'request').mockImplementation((opts: unknown, cb: unknown) => {
      const options = opts as { headers: Record<string, unknown> }
      capturedHeaders = options.headers
      const req = new EventEmitter() as http.ClientRequest
      req.write = (chunk: unknown) => {
        capturedBody += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
        return true
      }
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
              access_token: 'new-at-123',
              refresh_token: 'new-rt-456',
              expires_in: 600,
              refresh_token_expires_at: '2026-12-10T00:00:00.000Z',
            }),
          ),
        )
        res.emit('end')
        return req
      }
      return req
    })

    const result = await executeTokenRefreshRequest(
      {
        tokenUrl: 'http://auth.example.com/oauth/token',
        refreshToken: 'old-rt-000',
        clientId: 'client-1',
        clientSecret: 'secret-1',
      },
      {
        dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
      },
    )

    expect(capturedHeaders['content-type']).toBe('application/x-www-form-urlencoded')
    const parsedParams = new URLSearchParams(capturedBody)
    expect(parsedParams.get('grant_type')).toBe('refresh_token')
    expect(parsedParams.get('refresh_token')).toBe('old-rt-000')
    expect(parsedParams.get('client_id')).toBe('client-1')
    expect(parsedParams.get('client_secret')).toBe('secret-1')
    expect(result.accessToken).toBe('new-at-123')
    expect(result.refreshToken).toBe('new-rt-456')
    expect(result.expiresInSeconds).toBe(600)
    expect(result.refreshTokenExpiresAt?.toISOString()).toBe('2026-12-10T00:00:00.000Z')
  })

  it('never returns refresh/access/client secrets in serialized endpoints or logs', () => {
    const cred = {
      _id: '507f1f77bcf86cd799439099',
      tokenUrl: 'https://auth.example.com/oauth/token',
      clientId: 'public-client-id',
      encryptedClientSecret: encryptSecret('super-client-secret-value', key),
      encryptedRefreshToken: encryptSecret('super-refresh-token-value', key),
      encryptedAccessToken: encryptSecret('super-access-token-value', key),
      accessTokenExpiresAt: new Date('2026-12-05T11:00:00Z'),
      accessTokenTtlMs: 300_000,
      refreshTokenExpiresAt: new Date('2026-12-12T00:00:00Z'),
      status: 'ready',
      lastRefreshedAt: new Date('2026-12-05T10:55:00Z'),
      lastError: null,
      lastErrorType: null,
      tokenVersion: 2,
    } as unknown as AuthCredentialDocument

    const endpoint = {
      _id: '507f1f77bcf86cd799439012',
      name: 'Protected API',
      url: 'https://api.example.com/protected',
      method: 'GET',
      headers: [],
      auth: {
        mode: 'refresh_token',
        credentialId: cred._id,
      },
      body: '',
      expectedStatusCode: 200,
      timeoutMs: 10000,
      responseTimeThresholdMs: 1000,
      intervalMinutes: 5,
      enabled: true,
      consecutiveFailures: 0,
      latestCheck: {
        status: 'operational',
        checkedAt: new Date('2026-12-05T10:55:01Z'),
        statusCode: 200,
        responseTimeMs: 42,
        error: null,
        errorCategory: null,
      },
      createdAt: new Date('2026-12-05T10:00:00Z'),
      updatedAt: new Date('2026-12-05T10:55:01Z'),
    } as unknown as EndpointDocument

    const serialized = serializeEndpoint(endpoint, key, new Map([[String(cred._id), cred]]))
    const raw = JSON.stringify(serialized)

    expect(raw).not.toContain('super-client-secret-value')
    expect(raw).not.toContain('super-refresh-token-value')
    expect(raw).not.toContain('super-access-token-value')
    expect(serialized.auth).toEqual({
      mode: 'refresh_token',
      refreshProtocol: 'oauth2_form',
      responseMapping: null,
      credentialId: String(cred._id),
      tokenUrl: 'https://auth.example.com/oauth/token',
      clientId: 'public-client-id',
      hasClientSecret: true,
      hasRefreshToken: true,
      hasAccessToken: true,
      status: 'ready',
      accessTokenExpiresAt: '2026-12-05T11:00:00.000Z',
      refreshTokenExpiresAt: '2026-12-12T00:00:00.000Z',
      lastRefreshedAt: '2026-12-05T10:55:00.000Z',
      lastError: null,
    })

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    logger.error('Refresh error with Bearer secret-bearer-123 and refresh_token=rt-secret-999', {
      refreshToken: 'rt-secret-999',
      clientSecret: 'cs-secret-888',
      accessToken: 'at-secret-777',
    })
    const logged = String(errorSpy.mock.calls[0]?.[0] ?? '')
    expect(logged).not.toContain('secret-bearer-123')
    expect(logged).not.toContain('rt-secret-999')
    expect(logged).not.toContain('cs-secret-888')
    expect(logged).not.toContain('at-secret-777')

    expect(redactSecrets('Failed using rt-custom-token', ['rt-custom-token'])).toBe(
      'Failed using [REDACTED]',
    )
  })

  it('validates endpoint auth schemas and avoids duplicate incidents on auth errors', async () => {
    const validRefresh = createEndpointSchema.safeParse({
      name: 'Auth API',
      url: 'https://api.example.com/v1/me',
      intervalMinutes: 5,
      auth: {
        mode: 'refresh_token',
        tokenUrl: 'https://auth.example.com/oauth/token',
        refreshToken: 'rt-initial',
        clientId: 'my-client',
        clientSecret: 'my-secret',
      },
    })
    expect(validRefresh.success).toBe(true)

    const ssrfTokenUrl = createEndpointSchema.safeParse({
      name: 'Auth API',
      url: 'https://api.example.com/v1/me',
      intervalMinutes: 5,
      auth: {
        mode: 'refresh_token',
        tokenUrl: 'http://127.0.0.1:9000/token',
        refreshToken: 'rt-initial',
      },
    })
    expect(ssrfTokenUrl.success).toBe(false)

    const manualReplaceUpdate = updateEndpointSchema.safeParse({
      auth: {
        mode: 'refresh_token',
        tokenUrl: 'https://auth.example.com/oauth/token',
        refreshToken: 'rt-manual-replacement',
        keepExistingClientSecret: true,
      },
    })
    expect(manualReplaceUpdate.success).toBe(true)

    // Incident deduplication for auth errors
    const openIncidents: Array<{ id: string; category?: string; lastFailureReason: string }> = []
    const incidentRepo: IncidentRepository = {
      async findOpenByEndpoint() {
        return openIncidents[0]
          ? { id: openIncidents[0].id, openedAt: new Date(), failedChecksCount: 1 }
          : null
      },
      async createOpenIncident(data) {
        const id = `inc-${openIncidents.length + 1}`
        openIncidents.push({ id, category: data.category, lastFailureReason: data.lastFailureReason })
        return { id }
      },
      async incrementOpenIncident(id, data) {
        const found = openIncidents.find((i) => i.id === id)
        if (found) found.lastFailureReason = data.lastFailureReason
      },
      async resolveOpenIncident() {},
    }

    const r1 = await applyIncidentTransition(
      {
        endpointId: 'ep-auth',
        endpointName: 'Protected API',
        endpointUrl: 'https://api.example.com/v1/me',
        previousConsecutiveFailures: 0,
        outcome: 'failed',
        checkedAt: new Date(),
        error: 'Token refresh rejected (invalid_grant)',
        errorCategory: 'auth',
        isPermanentAuthFailure: true,
      },
      incidentRepo,
    )
    expect(r1.incidentAction).toBe('opened')
    expect(openIncidents).toHaveLength(1)
    expect(openIncidents[0].category).toBe('auth')

    const r2 = await applyIncidentTransition(
      {
        endpointId: 'ep-auth',
        endpointName: 'Protected API',
        endpointUrl: 'https://api.example.com/v1/me',
        previousConsecutiveFailures: 1,
        outcome: 'failed',
        checkedAt: new Date(),
        error: 'Token refresh rejected (invalid_grant)',
        errorCategory: 'auth',
        isPermanentAuthFailure: true,
      },
      incidentRepo,
    )
    expect(r2.incidentAction).toBe('updated')
    expect(openIncidents).toHaveLength(1)
  })
})

function makeFakeJwt(payload: Record<string, unknown>, header: Record<string, unknown> = { alg: 'HS256', typ: 'JWT' }): string {
  const encode = (obj: Record<string, unknown>) =>
    Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url')
  return `${encode(header)}.${encode(payload)}.fake-signature-segment`
}

describe('Custom JSON refresh-token contract and JWT exp scheduling', () => {
  const key = crypto.randomBytes(32)

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('sends POST application/json {"refresh_token":"..."}, parses nested success/data.tokens, and derives expiry from JWT exp/iat', async () => {
    const nowSec = Math.floor(Date.parse('2026-12-07T08:00:00Z') / 1000)
    const jwt1 = makeFakeJwt({ sub: 'svc-1', iat: nowSec, exp: nowSec + 3600 })

    let capturedBody = ''
    let capturedHeaders: Record<string, unknown> = {}

    vi.spyOn(http, 'request').mockImplementation((opts: unknown, cb: unknown) => {
      const options = opts as { method?: string; headers: Record<string, unknown> }
      expect(options.method).toBe('POST')
      capturedHeaders = options.headers
      const req = new EventEmitter() as http.ClientRequest
      req.write = (chunk: unknown) => {
        capturedBody += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
        return true
      }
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
              success: true,
              data: {
                tokens: {
                  access_token: jwt1,
                  refresh_token: 'rt-stable-1',
                },
              },
            }),
          ),
        )
        res.emit('end')
        return req
      }
      return req
    })

    const result = await executeTokenRefreshRequest(
      {
        refreshProtocol: 'custom_json',
        tokenUrl: 'http://auth.example.com/api/auth/refresh',
        refreshToken: 'rt-stable-1',
        clientId: 'ignored-client',
        clientSecret: 'ignored-secret',
      },
      {
        dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
        nowFn: () => nowSec * 1000,
      },
    )

    expect(capturedHeaders['content-type']).toBe('application/json')
    expect(JSON.parse(capturedBody)).toEqual({ refresh_token: 'rt-stable-1' })
    expect(result.accessToken).toBe(jwt1)
    expect(result.refreshToken).toBe('rt-stable-1')
    expect(result.accessTokenExpiresAt?.toISOString()).toBe(
      new Date((nowSec + 3600) * 1000).toISOString(),
    )
    expect(result.accessTokenTtlMs).toBe(3600 * 1000)
  })

  it('keeps existing refresh token when omitted and persists encrypted rotated token when a different refresh_token is returned', async () => {
    let nowMs = Date.parse('2026-12-07T08:00:00Z')
    const nowSec = Math.floor(nowMs / 1000)
    const jwt1 = makeFakeJwt({ iat: nowSec, exp: nowSec + 300 })
    const jwt2 = makeFakeJwt({ iat: nowSec + 280, exp: nowSec + 680 })

    const { repo, getRecord } = createInMemoryCredentialRepo({
      id: 'cred-custom',
      refreshProtocol: 'custom_json',
      responseMapping: null,
      tokenUrl: 'https://auth.example.com/api/auth/refresh',
      clientId: '',
      encryptedClientSecret: null,
      encryptedRefreshToken: encryptSecret('rt-initial-stable', key),
      encryptedAccessToken: null,
      tokenType: null,
      accessTokenExpiresAt: null,
      accessTokenTtlMs: null,
      refreshTokenExpiresAt: null,
      status: 'ready',
      lastRefreshedAt: null,
      lastError: null,
      lastErrorType: null,
      tokenVersion: 0,
    })

    let calls = 0
    const service = new AuthTokenService(key, {
      repo,
      nowFn: () => nowMs,
      sleepFn: async () => {},
      transport: async (input) => {
        calls += 1
        expect(input.refreshProtocol).toBe('custom_json')
        if (calls === 1) {
          // Provider omits refresh_token -> keep existing encrypted refresh token
          return {
            accessToken: jwt1,
            accessTokenExpiresAt: new Date((nowSec + 300) * 1000),
            accessTokenTtlMs: 300_000,
          }
        }
        if (calls === 2) {
          // Provider rotates refresh_token -> persist new encrypted refresh token
          expect(input.refreshToken).toBe('rt-initial-stable')
          return {
            accessToken: jwt2,
            refreshToken: 'rt-rotated-custom',
            accessTokenExpiresAt: new Date((nowSec + 680) * 1000),
            accessTokenTtlMs: 400_000,
          }
        }
        // Forced refresh after 401 uses the rotated refresh token
        expect(input.refreshToken).toBe('rt-rotated-custom')
        return {
          accessToken: makeFakeJwt({ iat: nowSec + 280, exp: nowSec + 900 }),
          accessTokenExpiresAt: new Date((nowSec + 900) * 1000),
          accessTokenTtlMs: 620_000,
        }
      },
    })

    // 1. Initial on-demand refresh when check runs
    const first = await service.getAccessTokenForCredential('cred-custom')
    expect(first).toEqual({ accessToken: jwt1, usedCachedToken: false })
    expect(decryptSecret(getRecord().encryptedRefreshToken, key)).toBe('rt-initial-stable')

    // 2. While within validity window (+200s, 100s > 30s buffer), no refresh call happens
    nowMs += 200_000
    const second = await service.getAccessTokenForCredential('cred-custom')
    expect(second).toEqual({ accessToken: jwt1, usedCachedToken: true })
    expect(calls).toBe(1)

    // 3. Near expiry (+80s => 20s remaining <= 30s buffer), refreshes on demand and stores rotated token
    nowMs += 80_000
    const third = await service.getAccessTokenForCredential('cred-custom')
    expect(third).toEqual({ accessToken: jwt2, usedCachedToken: false })
    expect(calls).toBe(2)
    expect(decryptSecret(getRecord().encryptedRefreshToken, key)).toBe('rt-rotated-custom')

    // 4. Forced refresh after an authorized check receives 401
    const fourth = await service.getAccessTokenForCredential('cred-custom', { forceRefresh: true })
    expect(fourth.usedCachedToken).toBe(false)
    expect(calls).toBe(3)
  })

  it('rejects malformed JWTs, missing/invalid exp/iat claims, already-expired tokens, and malformed envelopes', async () => {
    const nowMs = Date.parse('2026-12-07T08:00:00Z')
    const nowSec = Math.floor(nowMs / 1000)

    expect(() => parseJwtExpiryHint('not-a-jwt', nowMs)).toThrow(ReauthorizationRequiredError)
    expect(() => parseJwtExpiryHint(makeFakeJwt({ sub: '1' }), nowMs)).toThrow(
      /missing a valid numeric exp claim/i,
    )
    expect(() =>
      parseJwtExpiryHint(makeFakeJwt({ iat: nowSec + 100, exp: nowSec + 50 }), nowMs),
    ).toThrow(/exp claim must be greater than iat claim/i)
    expect(() =>
      parseJwtExpiryHint(makeFakeJwt({ iat: nowSec - 600, exp: nowSec - 10 }), nowMs),
    ).toThrow(/already-expired/i)

    const mockHttpBody = (statusCode: number, body: unknown) => {
      vi.spyOn(http, 'request').mockImplementation((_opts: unknown, cb: unknown) => {
        const req = new EventEmitter() as http.ClientRequest
        req.write = () => true
        req.destroy = () => req
        req.end = () => {
          const res = new EventEmitter() as http.IncomingMessage
          res.statusCode = statusCode
          res.headers = { 'content-type': 'application/json' }
          ;(cb as (r: http.IncomingMessage) => void)(res)
          res.emit('data', Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)))
          res.emit('end')
          return req
        }
        return req
      })
    }

    // success: false -> ReauthorizationRequiredError (auth)
    mockHttpBody(200, { success: false, message: 'Refresh token revoked' })
    await expect(
      executeTokenRefreshRequest(
        {
          refreshProtocol: 'custom_json',
          tokenUrl: 'http://auth.example.com/api/auth/refresh',
          refreshToken: 'rt-1',
        },
        { dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }], nowFn: () => nowMs },
      ),
    ).rejects.toMatchObject({ name: 'ReauthorizationRequiredError', errorCategory: 'auth' })

    // Missing data.tokens -> ReauthorizationRequiredError (config)
    mockHttpBody(200, { success: true, data: {} })
    await expect(
      executeTokenRefreshRequest(
        {
          refreshProtocol: 'custom_json',
          tokenUrl: 'http://auth.example.com/api/auth/refresh',
          refreshToken: 'rt-1',
        },
        { dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }], nowFn: () => nowMs },
      ),
    ).rejects.toMatchObject({ name: 'ReauthorizationRequiredError', errorCategory: 'config' })

    // Invalid refresh_token type -> ReauthorizationRequiredError (config)
    mockHttpBody(200, {
      success: true,
      data: {
        tokens: {
          access_token: makeFakeJwt({ iat: nowSec, exp: nowSec + 300 }),
          refresh_token: 12345,
        },
      },
    })
    await expect(
      executeTokenRefreshRequest(
        {
          refreshProtocol: 'custom_json',
          tokenUrl: 'http://auth.example.com/api/auth/refresh',
          refreshToken: 'rt-1',
        },
        { dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }], nowFn: () => nowMs },
      ),
    ).rejects.toMatchObject({ name: 'ReauthorizationRequiredError', errorCategory: 'config' })

    // HTTP 503 -> TransientTokenRefreshError
    mockHttpBody(503, { success: false })
    await expect(
      executeTokenRefreshRequest(
        {
          refreshProtocol: 'custom_json',
          tokenUrl: 'http://auth.example.com/api/auth/refresh',
          refreshToken: 'rt-1',
        },
        { dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }], nowFn: () => nowMs },
      ),
    ).rejects.toBeInstanceOf(TransientTokenRefreshError)

    // HTTP 405 -> explicit method/config ReauthorizationRequiredError (never parsed as success)
    mockHttpBody(405, {
      success: true,
      data: { tokens: { access_token: makeFakeJwt({ iat: nowSec, exp: nowSec + 300 }) } },
    })
    await expect(
      executeTokenRefreshRequest(
        {
          refreshProtocol: 'custom_json',
          tokenUrl: 'http://auth.example.com/api/v1/profile',
          refreshToken: 'rt-1',
        },
        { dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }], nowFn: () => nowMs },
      ),
    ).rejects.toMatchObject({
      name: 'ReauthorizationRequiredError',
      errorCategory: 'config',
      message: expect.stringContaining('HTTP 405'),
    })
  })

  it('logs HTTP status and JSON property names safely without token values and preserves PATCH on monitored profile endpoint', async () => {
    const nowSec = Math.floor(Date.now() / 1000)
    const jwt = makeFakeJwt({ sub: 'profile-user', iat: nowSec, exp: nowSec + 1800 })
    const secretRefresh = 'rt-super-secret-value-do-not-log'

    expect(
      extractSafeJsonPropertyNames({
        success: true,
        data: { tokens: { access_token: jwt, refresh_token: secretRefresh } },
      }),
    ).toEqual(['success', 'data', 'data.tokens', 'data.tokens.access_token', 'data.tokens.refresh_token'])

    const infoSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(dns.promises, 'lookup').mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
    ] as never)

    const requests: Array<{ method?: string; path?: string; headers: Record<string, string>; body: string }> = []
    vi.spyOn(https, 'request').mockImplementation((opts: unknown, cb: unknown) => {
      const options = opts as { method?: string; path?: string; headers?: Record<string, unknown> }
      const headers: Record<string, string> = {}
      for (const [k, v] of Object.entries(options.headers ?? {})) {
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
        requests.push({ method: options.method, path: options.path, headers, body })
        const res = new EventEmitter() as http.IncomingMessage
        res.headers = { 'content-type': 'application/json' }
        if (options.path === '/api/v1/auth/refresh') {
          res.statusCode = 200
          ;(cb as (r: http.IncomingMessage) => void)(res)
          res.emit(
            'data',
            Buffer.from(
              JSON.stringify({
                success: true,
                data: {
                  tokens: {
                    access_token: jwt,
                    refresh_token: secretRefresh,
                  },
                },
              }),
            ),
          )
        } else {
          res.statusCode = 200
          ;(cb as (r: http.IncomingMessage) => void)(res)
          res.emit('data', Buffer.from(JSON.stringify({ success: true })))
        }
        res.emit('end')
        return req
      }
      return req
    })

    const { repo } = createInMemoryCredentialRepo({
      id: 'cred-profile-patch',
      refreshProtocol: 'custom_json',
      responseMapping: null,
      tokenUrl: 'https://api.example.com/api/v1/auth/refresh',
      clientId: '',
      encryptedClientSecret: null,
      encryptedRefreshToken: encryptSecret(secretRefresh, key),
      encryptedAccessToken: null,
      tokenType: null,
      accessTokenExpiresAt: null,
      accessTokenTtlMs: null,
      refreshTokenExpiresAt: null,
      status: 'ready',
      lastRefreshedAt: null,
      lastError: null,
      lastErrorType: null,
      tokenVersion: 0,
    })

    const authTokenService = new AuthTokenService(key, { repo })
    vi.spyOn(EndpointModel, 'findById').mockResolvedValue({
      _id: 'ep-profile-1',
      workspaceId: 'ws-1',
      name: 'Profile Update API',
      url: 'https://api.example.com/api/v1/profile',
      method: 'PATCH',
      headers: [],
      auth: { mode: 'refresh_token', credentialId: 'cred-profile-1' },
      body: '{"name":"Test"}',
      bodyFormat: 'json',
      expectedStatusCode: 200,
      timeoutMs: 5000,
      responseTimeThresholdMs: 1000,
      enabled: true,
      consecutiveFailures: 0,
      latestCheck: { status: 'operational' },
    } as never)
    vi.spyOn(EndpointModel, 'updateOne').mockResolvedValue({} as never)
    vi.spyOn(AuthCredentialModel, 'findById').mockResolvedValue(null)
    const { CheckResultModel } = await import('../src/models/CheckResult')
    const { IncidentModel } = await import('../src/models/Incident')
    vi.spyOn(CheckResultModel, 'create').mockResolvedValue({ _id: 'chk-1' } as never)
    vi.spyOn(IncidentModel, 'findOne').mockReturnValue({ lean: async () => null } as never)

    const outcome = await runEndpointCheck('ep-profile-1', key, {
      authTokenService: new AuthTokenService(key, {
        repo: {
          ...repo,
          async findById() {
            return repo.findById('cred-profile-patch')
          },
        },
      }),
    })
    void authTokenService

    expect(outcome).toEqual({ skipped: false, outcome: 'operational' })
    expect(requests).toHaveLength(2)

    // 1st request: refresh endpoint must receive POST + application/json + {"refresh_token": ...}
    expect(requests[0].method).toBe('POST')
    expect(requests[0].path).toBe('/api/v1/auth/refresh')
    expect(requests[0].headers['content-type']).toBe('application/json')
    expect(JSON.parse(requests[0].body)).toEqual({ refresh_token: secretRefresh })

    // 2nd request: monitored profile endpoint must keep PATCH + Bearer <jwt>
    expect(requests[1].method).toBe('PATCH')
    expect(requests[1].path).toBe('/api/v1/profile')
    expect(requests[1].headers.authorization).toBe(`Bearer ${jwt}`)

    // Safe diagnostics log: HTTP status + JSON property names only, never token values
    const allLogs = infoSpy.mock.calls.map((c) => String(c[0])).join('\n')
    expect(allLogs).toContain('"statusCode":200')
    expect(allLogs).toContain('"data.tokens.access_token"')
    expect(allLogs).not.toContain(jwt)
    expect(allLogs).not.toContain(secretRefresh)
  })

  it('validates custom_json protocol schema and keeps runEndpointCheck reference intact', () => {
    expect(typeof runEndpointCheck).toBe('function')
    const parsed = createEndpointSchema.safeParse({
      name: 'Custom Auth API',
      url: 'https://api.example.com/v1/orders',
      intervalMinutes: 5,
      auth: {
        mode: 'refresh_token',
        refreshProtocol: 'custom_json',
        tokenUrl: 'https://auth.example.com/api/auth/refresh',
        refreshToken: 'rt-custom-secret',
      },
    })
    expect(parsed.success).toBe(true)
    if (parsed.success && parsed.data.auth.mode === 'refresh_token') {
      expect(parsed.data.auth.refreshProtocol).toBe('custom_json')
    }
  })
})

describe('Configurable token-response field mappings', () => {
  const key = crypto.randomBytes(32)

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('rejects prototype-pollution or code-like mapping paths and traverses dot paths safely', () => {
    expect(
      createEndpointSchema.safeParse({
        name: 'Bad Path',
        url: 'https://api.example.com/v1/me',
        intervalMinutes: 5,
        auth: {
          mode: 'refresh_token',
          refreshProtocol: 'custom_json',
          tokenUrl: 'https://auth.example.com/refresh',
          refreshToken: 'rt-1',
          responseMapping: {
            accessTokenPath: 'data.__proto__.polluted',
          },
        },
      }).success,
    ).toBe(false)

    expect(
      createEndpointSchema.safeParse({
        name: 'Code Path',
        url: 'https://api.example.com/v1/me',
        intervalMinutes: 5,
        auth: {
          mode: 'refresh_token',
          refreshProtocol: 'custom_json',
          tokenUrl: 'https://auth.example.com/refresh',
          refreshToken: 'rt-1',
          responseMapping: {
            accessTokenPath: 'data["tokens"].access_token()',
          },
        },
      }).success,
    ).toBe(false)

    expect(getValueAtDotPath({ data: { access_token: 'tok' } }, 'data.access_token')).toBe('tok')
    expect(getValueAtDotPath({ data: { access_token: 'tok' } }, 'data.__proto__')).toBeUndefined()
  })

  it('supports direct fields (data.access_token, data.expires_in) without changing request method/headers/body', async () => {
    const nowMs = Date.parse('2026-12-07T10:00:00Z')
    let capturedMethod: string | undefined
    let capturedContentType: unknown
    let capturedBody = ''

    vi.spyOn(http, 'request').mockImplementation((opts: unknown, cb: unknown) => {
      const options = opts as { method?: string; headers: Record<string, unknown> }
      capturedMethod = options.method
      capturedContentType = options.headers['content-type']
      const req = new EventEmitter() as http.ClientRequest
      req.write = (chunk: unknown) => {
        capturedBody += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
        return true
      }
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
                access_token: 'opaque-direct-access-token',
                refresh_token: 'rotated-direct-rt',
                expires_in: 900,
                token_type: 'JWT',
              },
            }),
          ),
        )
        res.emit('end')
        return req
      }
      return req
    })

    const result = await executeTokenRefreshRequest(
      {
        refreshProtocol: 'custom_json',
        responseMapping: {
          accessTokenPath: 'data.access_token',
          refreshTokenPath: 'data.refresh_token',
          expiresInPath: 'data.expires_in',
          tokenTypePath: 'data.token_type',
        },
        tokenUrl: 'http://auth.example.com/refresh',
        refreshToken: 'rt-initial',
      },
      { dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }], nowFn: () => nowMs },
    )

    expect(capturedMethod).toBe('POST')
    expect(capturedContentType).toBe('application/json')
    expect(JSON.parse(capturedBody)).toEqual({ refresh_token: 'rt-initial' })
    expect(result.accessToken).toBe('opaque-direct-access-token')
    expect(result.refreshToken).toBe('rotated-direct-rt')
    expect(result.tokenType).toBe('JWT')
    expect(result.expiresInSeconds).toBe(900)
    expect(result.accessTokenExpiresAt?.toISOString()).toBe('2026-12-07T10:15:00.000Z')
  })

  it('supports nested fields (data.tokens.access_token), optional refresh/expiry paths, and rejects unresolvable expiry or missing required fields', async () => {
    const nowMs = Date.parse('2026-12-07T10:00:00Z')
    const nowSec = Math.floor(nowMs / 1000)
    const jwt = makeFakeJwt({ iat: nowSec, exp: nowSec + 1200 })

    const mockJson = (payload: unknown, statusCode = 200) => {
      vi.spyOn(http, 'request').mockImplementation((_opts: unknown, cb: unknown) => {
        const req = new EventEmitter() as http.ClientRequest
        req.write = () => true
        req.destroy = () => req
        req.end = () => {
          const res = new EventEmitter() as http.IncomingMessage
          res.statusCode = statusCode
          res.headers = { 'content-type': 'application/json' }
          ;(cb as (r: http.IncomingMessage) => void)(res)
          res.emit('data', Buffer.from(JSON.stringify(payload)))
          res.emit('end')
          return req
        }
        return req
      })
    }

    // 1. Nested data.tokens.access_token with omitted refreshTokenPath and absent expiresInPath (falls back to JWT exp)
    mockJson({
      success: true,
      data: {
        tokens: {
          access_token: jwt,
        },
      },
    })

    const { repo, getRecord } = createInMemoryCredentialRepo({
      id: 'cred-mapped-nested',
      refreshProtocol: 'custom_json',
      responseMapping: {
        accessTokenPath: 'data.tokens.access_token',
        refreshTokenPath: 'data.tokens.refresh_token',
        expiresInPath: null,
        tokenTypePath: null,
      },
      tokenUrl: 'http://auth.example.com/refresh',
      clientId: '',
      encryptedClientSecret: null,
      encryptedRefreshToken: encryptSecret('rt-keep-unchanged', key),
      encryptedAccessToken: null,
      tokenType: null,
      accessTokenExpiresAt: null,
      accessTokenTtlMs: null,
      refreshTokenExpiresAt: null,
      status: 'ready',
      lastRefreshedAt: null,
      lastError: null,
      lastErrorType: null,
      tokenVersion: 0,
    })

    const service = new AuthTokenService(key, {
      repo,
      dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
      nowFn: () => nowMs,
      sleepFn: async () => {},
    })

    const acquired = await service.getAccessTokenForCredential('cred-mapped-nested')
    expect(acquired).toEqual({ accessToken: jwt, usedCachedToken: false })
    expect(decryptSecret(getRecord().encryptedRefreshToken, key)).toBe('rt-keep-unchanged')
    expect(getRecord().accessTokenExpiresAt?.toISOString()).toBe(
      new Date((nowSec + 1200) * 1000).toISOString(),
    )

    // 2. Opaque token without expires_in path or JWT exp -> clear configuration error (never silent success)
    mockJson({ data: { access_token: 'opaque-without-expiry' } })
    await expect(
      executeTokenRefreshRequest(
        {
          refreshProtocol: 'custom_json',
          responseMapping: {
            accessTokenPath: 'data.access_token',
            expiresInPath: 'data.expires_in',
          },
          tokenUrl: 'http://auth.example.com/refresh',
          refreshToken: 'rt-1',
        },
        { dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }], nowFn: () => nowMs },
      ),
    ).rejects.toMatchObject({
      name: 'ReauthorizationRequiredError',
      errorCategory: 'config',
      message: expect.stringContaining('Unable to determine access token expiry'),
    })

    // 3. Invalid expires_in value -> clear configuration error
    mockJson({ data: { access_token: jwt, expires_in: 'not-a-number' } })
    await expect(
      executeTokenRefreshRequest(
        {
          refreshProtocol: 'custom_json',
          responseMapping: {
            accessTokenPath: 'data.access_token',
            expiresInPath: 'data.expires_in',
          },
          tokenUrl: 'http://auth.example.com/refresh',
          refreshToken: 'rt-1',
        },
        { dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }], nowFn: () => nowMs },
      ),
    ).rejects.toMatchObject({
      name: 'ReauthorizationRequiredError',
      errorCategory: 'config',
    })

    // 4. Missing required access token at configured path -> testRefreshConfiguration reports missing without exposing tokens
    mockJson({ data: { other_field: 'hello' } })
    const probeFailed = await service.testRefreshConfiguration({
      refreshProtocol: 'custom_json',
      responseMapping: {
        accessTokenPath: 'data.access_token',
        expiresInPath: 'data.expires_in',
      },
      tokenUrl: 'http://auth.example.com/refresh',
      refreshToken: 'rt-secret-probe',
    })
    expect(probeFailed.ok).toBe(false)
    expect(probeFailed.statusCode).toBe(200)
    expect(probeFailed.fields.accessTokenFound).toBe(false)
    expect(probeFailed.jsonKeys).toEqual(['data', 'data.other_field'])
    expect(JSON.stringify(probeFailed)).not.toContain('rt-secret-probe')

    // 5. Successful testRefreshConfiguration reports found fields without exposing token values
    mockJson({
      data: {
        access_token: 'secret-access-value-never-returned',
        refresh_token: 'secret-refresh-value-never-returned',
        expires_in: 600,
        token_type: 'Bearer',
      },
    })
    const probeOk = await service.testRefreshConfiguration({
      refreshProtocol: 'custom_json',
      responseMapping: {
        accessTokenPath: 'data.access_token',
        refreshTokenPath: 'data.refresh_token',
        expiresInPath: 'data.expires_in',
        tokenTypePath: 'data.token_type',
      },
      tokenUrl: 'http://auth.example.com/refresh',
      refreshToken: 'rt-secret-probe',
    })
    expect(probeOk.ok).toBe(true)
    expect(probeOk.statusCode).toBe(200)
    expect(probeOk.fields).toEqual({
      accessTokenFound: true,
      refreshTokenFound: true,
      expiryFound: true,
      expirySource: 'mapped_path',
      tokenTypeFound: true,
      tokenType: 'Bearer',
    })
    expect(JSON.stringify(probeOk)).not.toContain('secret-access-value-never-returned')
    expect(JSON.stringify(probeOk)).not.toContain('secret-refresh-value-never-returned')
    expect(JSON.stringify(probeOk)).not.toContain('rt-secret-probe')
  })
})
