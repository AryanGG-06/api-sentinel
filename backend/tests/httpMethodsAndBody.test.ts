import { EventEmitter } from 'node:events'
import http from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { executeHttpCheck } from '../src/services/httpCheckService'
import { HttpMethod } from '../src/types/monitoring'
import {
  createEndpointSchema,
  listEndpointsQuerySchema,
  testConnectionSchema,
  updateEndpointSchema,
} from '../src/validators/endpointValidator'

interface CapturedRequest {
  method: string | undefined
  headers: Record<string, string>
  body: string
  bodyBuffer: Buffer
}

function mockHttpTransport(responseSpec: {
  statusCode: number
  headers?: http.IncomingHttpHeaders
  body?: string
}): { captured: CapturedRequest[] } {
  const captured: CapturedRequest[] = []

  vi.spyOn(http, 'request').mockImplementation((opts: unknown, cb: unknown) => {
    const options = opts as http.RequestOptions
    const rawHeaders = (options.headers ?? {}) as Record<string, unknown>
    const normalizedHeaders: Record<string, string> = {}
    for (const [k, v] of Object.entries(rawHeaders)) {
      normalizedHeaders[k.toLowerCase()] = String(v)
    }

    const chunks: Buffer[] = []
    const record: CapturedRequest = {
      method: options.method,
      headers: normalizedHeaders,
      body: '',
      bodyBuffer: Buffer.alloc(0),
    }
    captured.push(record)

    const req = new EventEmitter() as http.ClientRequest
    req.write = (chunk: unknown) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')
      chunks.push(buf)
      record.bodyBuffer = Buffer.concat(chunks)
      record.body = record.bodyBuffer.toString('utf8')
      return true
    }
    req.destroy = () => req
    req.end = () => {
      const res = new EventEmitter() as http.IncomingMessage
      res.statusCode = responseSpec.statusCode
      res.headers = responseSpec.headers ?? {}
      ;(cb as (r: http.IncomingMessage) => void)(res)
      if (responseSpec.body && options.method !== 'HEAD') {
        res.emit('data', Buffer.from(responseSpec.body, 'utf8'))
      }
      res.emit('end')
      return req
    }
    return req
  })

  return { captured }
}

const publicDnsLookup = async () => [{ address: '93.184.216.34', family: 4 as const }]

describe('HTTP methods and request-body execution', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each<HttpMethod>(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])(
    'sends configured body and explicit headers for %s without inferring Content-Type',
    async (method) => {
      const { captured } = mockHttpTransport({ statusCode: 200, body: '{"ok":true}' })
      const payload = '{"ping":true}'

      const result = await executeHttpCheck(
        {
          url: 'http://api.example.com/v1/resource',
          method,
          headers: {
            'X-Custom-Header': 'custom-val',
            Authorization: 'Bearer test-token',
          },
          body: payload,
          expectedStatusCode: 200,
          timeoutMs: 5000,
          responseTimeThresholdMs: 1000,
        },
        { dnsLookup: publicDnsLookup },
      )

      expect(result.outcome).toBe('operational')
      expect(result.statusCode).toBe(200)
      expect(captured).toHaveLength(1)
      expect(captured[0].method).toBe(method)
      expect(captured[0].body).toBe(payload)
      expect(captured[0].headers['x-custom-header']).toBe('custom-val')
      expect(captured[0].headers['authorization']).toBe('Bearer test-token')
      expect(captured[0].headers['content-length']).toBe(String(Buffer.byteLength(payload, 'utf8')))
      expect(captured[0].headers['content-type']).toBeUndefined()
    },
  )

  it.each([
    ['json', 'application/json'],
    ['text', 'text/plain; charset=utf-8'],
    ['urlencoded', 'application/x-www-form-urlencoded'],
  ] as const)('adds the %s Content-Type for a non-empty body', async (bodyFormat, contentType) => {
    const { captured } = mockHttpTransport({ statusCode: 200 })

    await executeHttpCheck(
      {
        url: 'http://api.example.com/v1/resource',
        method: 'POST',
        headers: {},
        body: 'payload',
        bodyFormat,
        expectedStatusCode: 200,
        timeoutMs: 5000,
        responseTimeThresholdMs: 1000,
      },
      { dnsLookup: publicDnsLookup },
    )

    expect(captured[0].headers['content-type']).toBe(contentType)
  })

  it('captures only a bounded, sanitized JSON excerpt for failed checks when enabled', async () => {
    const body = JSON.stringify({
      error: 'Database timeout for alice@example.com',
      access_token: 'sensitive-access-token-123',
      message: 'The service returned secret-api-key-value',
    })
    mockHttpTransport({
      statusCode: 500,
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body,
    })

    const result = await executeHttpCheck(
      {
        url: 'http://api.example.com/v1/orders',
        method: 'GET',
        headers: { 'X-Api-Key': 'secret-api-key-value' },
        expectedStatusCode: 200,
        timeoutMs: 5000,
        responseTimeThresholdMs: 1000,
        captureFailureResponseBody: true,
      },
      { dnsLookup: publicDnsLookup },
    )

    expect(result.outcome).toBe('failed')
    expect(result.sanitizedResponseBodyExcerpt).toContain('Database timeout')
    expect(result.sanitizedResponseBodyExcerpt).not.toContain('alice@example.com')
    expect(result.sanitizedResponseBodyExcerpt).not.toContain('sensitive-access-token-123')
    expect(result.sanitizedResponseBodyExcerpt).not.toContain('secret-api-key-value')
  })

  it('does not retain response bodies when disabled or when the check succeeds', async () => {
    mockHttpTransport({
      statusCode: 500,
      headers: { 'content-type': 'text/plain' },
      body: 'backend failure',
    })
    const disabledResult = await executeHttpCheck(
      {
        url: 'http://api.example.com/v1/orders',
        method: 'GET',
        headers: {},
        expectedStatusCode: 200,
        timeoutMs: 5000,
        responseTimeThresholdMs: 1000,
      },
      { dnsLookup: publicDnsLookup },
    )
    expect(disabledResult.sanitizedResponseBodyExcerpt).toBeUndefined()

    vi.restoreAllMocks()
    mockHttpTransport({
      statusCode: 200,
      headers: { 'content-type': 'text/plain' },
      body: 'healthy',
    })
    const successfulResult = await executeHttpCheck(
      {
        url: 'http://api.example.com/v1/health',
        method: 'GET',
        headers: {},
        expectedStatusCode: 200,
        timeoutMs: 5000,
        responseTimeThresholdMs: 1000,
        captureFailureResponseBody: true,
      },
      { dnsLookup: publicDnsLookup },
    )
    expect(successfulResult.outcome).toBe('operational')
    expect(successfulResult.sanitizedResponseBodyExcerpt).toBeUndefined()
  })

  it('preserves an explicitly configured Content-Type over the selected body format', async () => {
    const { captured } = mockHttpTransport({ statusCode: 200 })

    await executeHttpCheck(
      {
        url: 'http://api.example.com/v1/resource',
        method: 'POST',
        headers: { 'cOnTeNt-TyPe': 'application/vnd.example+json' },
        body: '{"payload":true}',
        bodyFormat: 'json',
        expectedStatusCode: 200,
        timeoutMs: 5000,
        responseTimeThresholdMs: 1000,
      },
      { dnsLookup: publicDnsLookup },
    )

    expect(captured[0].headers['content-type']).toBe('application/vnd.example+json')
  })

  it('sends no body and no Content-Length for GET when body is empty', async () => {
    const { captured } = mockHttpTransport({ statusCode: 200, body: 'ok' })

    const result = await executeHttpCheck(
      {
        url: 'http://api.example.com/v1/health',
        method: 'GET',
        headers: { Accept: 'application/json' },
        body: '',
        expectedStatusCode: 200,
        timeoutMs: 5000,
        responseTimeThresholdMs: 1000,
      },
      { dnsLookup: publicDnsLookup },
    )

    expect(result.outcome).toBe('operational')
    expect(captured[0].method).toBe('GET')
    expect(captured[0].body).toBe('')
    expect(captured[0].headers['content-length']).toBeUndefined()
    expect(captured[0].headers['accept']).toBe('application/json')
  })

  it('does not send a request body for HEAD and evaluates status without response body', async () => {
    const { captured } = mockHttpTransport({
      statusCode: 204,
      headers: {
        // Large Content-Length header on HEAD must not trigger body-size rejection since HEAD has no body
        'content-length': String(10 * 1024 * 1024),
      },
    })

    const okResult = await executeHttpCheck(
      {
        url: 'http://api.example.com/v1/asset',
        method: 'HEAD',
        headers: { 'X-Probe': 'head-check' },
        body: '{"shouldBeIgnored":true}',
        expectedStatusCode: 204,
        timeoutMs: 5000,
        responseTimeThresholdMs: 1000,
      },
      { dnsLookup: publicDnsLookup },
    )

    expect(okResult.outcome).toBe('operational')
    expect(okResult.statusCode).toBe(204)
    expect(okResult.responseSizeBytes).toBe(0)
    expect(captured).toHaveLength(1)
    expect(captured[0].method).toBe('HEAD')
    expect(captured[0].body).toBe('')
    expect(captured[0].headers['content-length']).toBeUndefined()
    expect(captured[0].headers['x-probe']).toBe('head-check')

    // Unexpected status on HEAD still marks check as failed
    const failResult = await executeHttpCheck(
      {
        url: 'http://api.example.com/v1/missing',
        method: 'HEAD',
        headers: {},
        body: '',
        expectedStatusCode: 200,
        timeoutMs: 5000,
        responseTimeThresholdMs: 1000,
      },
      { dnsLookup: publicDnsLookup },
    )
    expect(failResult.outcome).toBe('failed')
    expect(failResult.statusCode).toBe(204)
    expect(failResult.error).toContain('Expected status 200 but received 204')
  })

  it('validates HEAD and OPTIONS in endpoint schemas and rejects unsupported methods', () => {
    const bodyFormatConfig = createEndpointSchema.safeParse({
      name: 'JSON Probe',
      url: 'https://api.example.com/v1/probe',
      method: 'POST',
      body: '{"scope":"read"}',
      bodyFormat: 'json',
      intervalMinutes: 5,
    })
    expect(bodyFormatConfig.success).toBe(true)

    expect(
      createEndpointSchema.safeParse({
        name: 'Invalid Format',
        url: 'https://api.example.com/v1/probe',
        bodyFormat: 'multipart',
        intervalMinutes: 5,
      }).success,
    ).toBe(false)

    for (const method of ['HEAD', 'OPTIONS'] as const) {
      const created = createEndpointSchema.safeParse({
        name: `${method} Probe`,
        url: 'https://api.example.com/v1/probe',
        method,
        body: method === 'OPTIONS' ? '{"scope":"read"}' : '',
        intervalMinutes: 5,
      })
      expect(created.success, `createEndpointSchema should accept ${method}`).toBe(true)

      const updated = updateEndpointSchema.safeParse({ method })
      expect(updated.success, `updateEndpointSchema should accept ${method}`).toBe(true)

      const tested = testConnectionSchema.safeParse({
        url: 'https://api.example.com/v1/probe',
        method,
      })
      expect(tested.success, `testConnectionSchema should accept ${method}`).toBe(true)

      const listed = listEndpointsQuerySchema.safeParse({ method })
      expect(listed.success, `listEndpointsQuerySchema should accept ${method}`).toBe(true)
    }

    for (const unsupported of ['TRACE', 'CONNECT', 'PURGE', 'head', '']) {
      expect(
        createEndpointSchema.safeParse({
          name: 'Bad Method',
          url: 'https://api.example.com/v1/probe',
          method: unsupported,
          intervalMinutes: 5,
        }).success,
        `createEndpointSchema should reject ${unsupported}`,
      ).toBe(false)

      expect(
        updateEndpointSchema.safeParse({ method: unsupported }).success,
        `updateEndpointSchema should reject ${unsupported}`,
      ).toBe(false)

      expect(
        testConnectionSchema.safeParse({
          url: 'https://api.example.com/v1/probe',
          method: unsupported,
        }).success,
        `testConnectionSchema should reject ${unsupported}`,
      ).toBe(false)
    }
  })
})

describe('Postman-style request body modes and automatic headers', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('sends no body and no automatic Content-Type in none mode even on POST', async () => {
    const { captured } = mockHttpTransport({ statusCode: 200 })

    await executeHttpCheck(
      {
        url: 'http://api.example.com/v1/none',
        method: 'POST',
        headers: {},
        body: 'ignored legacy string',
        requestBody: { mode: 'none' },
        expectedStatusCode: 200,
        timeoutMs: 5000,
        responseTimeThresholdMs: 1000,
      },
      { dnsLookup: publicDnsLookup },
    )

    expect(captured[0].bodyBuffer.byteLength).toBe(0)
    expect(captured[0].headers['content-type']).toBeUndefined()
    expect(captured[0].headers['content-length']).toBeUndefined()
    expect(captured[0].headers['postman-token']).toBeUndefined()
  })

  it.each([
    ['json', '', 'application/json', '{"ok":true}'],
    ['text', '', 'text/plain; charset=utf-8', 'hello world'],
    ['xml', '', 'application/xml', '<ping>ok</ping>'],
    ['custom', 'application/vnd.api+json', 'application/vnd.api+json', '{"data":{}}'],
  ] as const)(
    'sends raw %s payload with automatic Content-Type and does not infer from method',
    async (subtype, customMediaType, expectedContentType, content) => {
      const { captured } = mockHttpTransport({ statusCode: 200 })

      await executeHttpCheck(
        {
          url: 'http://api.example.com/v1/raw',
          method: 'GET',
          headers: {},
          requestBody: {
            mode: 'raw',
            subtype,
            contentType: customMediaType,
            content,
          },
          expectedStatusCode: 200,
          timeoutMs: 5000,
          responseTimeThresholdMs: 1000,
        },
        { dnsLookup: publicDnsLookup },
      )

      expect(captured[0].method).toBe('GET')
      expect(captured[0].body).toBe(content)
      expect(captured[0].headers['content-type']).toBe(expectedContentType)
      expect(captured[0].headers['content-length']).toBe(
        String(Buffer.byteLength(content, 'utf8')),
      )
    },
  )

  it('encodes x-www-form-urlencoded pairs accurately and honors custom Content-Type', async () => {
    const { captured } = mockHttpTransport({ statusCode: 200 })

    await executeHttpCheck(
      {
        url: 'http://api.example.com/v1/form',
        method: 'POST',
        headers: {},
        requestBody: {
          mode: 'urlencoded',
          fields: [
            { key: 'user name', value: 'Alex Smith & Co' },
            { key: 'role', value: 'admin' },
          ],
        },
        expectedStatusCode: 200,
        timeoutMs: 5000,
        responseTimeThresholdMs: 1000,
      },
      { dnsLookup: publicDnsLookup },
    )

    expect(captured[0].body).toBe('user+name=Alex+Smith+%26+Co&role=admin')
    expect(captured[0].headers['content-type']).toBe('application/x-www-form-urlencoded')
    expect(captured[0].headers['content-length']).toBe(
      String(Buffer.byteLength('user+name=Alex+Smith+%26+Co&role=admin', 'utf8')),
    )

    await executeHttpCheck(
      {
        url: 'http://api.example.com/v1/form',
        method: 'POST',
        headers: { 'Content-Type': 'application/x-custom-form' },
        requestBody: {
          mode: 'urlencoded',
          fields: [{ key: 'a', value: '1' }],
        },
        expectedStatusCode: 200,
        timeoutMs: 5000,
        responseTimeThresholdMs: 1000,
      },
      { dnsLookup: publicDnsLookup },
    )
    expect(captured[1].headers['content-type']).toBe('application/x-custom-form')
  })

  it('generates a fresh multipart boundary per form-data request matching the body and preserves binary bytes', async () => {
    const { captured } = mockHttpTransport({ statusCode: 200 })
    const fileBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x10])

    for (let i = 0; i < 2; i += 1) {
      await executeHttpCheck(
        {
          url: 'http://api.example.com/v1/upload',
          method: 'POST',
          headers: {},
          requestBody: {
            mode: 'form_data',
            fields: [
              { key: 'description', type: 'text', value: 'logo asset' },
              {
                key: 'file',
                type: 'file',
                fileName: 'logo.png',
                contentType: 'image/png',
                data: fileBytes,
              },
            ],
          },
          expectedStatusCode: 200,
          timeoutMs: 5000,
          responseTimeThresholdMs: 1000,
        },
        { dnsLookup: publicDnsLookup },
      )
    }

    expect(captured).toHaveLength(2)
    const ct1 = captured[0].headers['content-type']
    const ct2 = captured[1].headers['content-type']
    expect(ct1).toMatch(/^multipart\/form-data; boundary=----APISentinelBoundary[0-9a-f]+$/)
    expect(ct2).toMatch(/^multipart\/form-data; boundary=----APISentinelBoundary[0-9a-f]+$/)
    expect(ct1).not.toBe(ct2)

    const boundary1 = ct1.split('boundary=')[1]!
    expect(captured[0].bodyBuffer.includes(Buffer.from(`--${boundary1}\r\n`))).toBe(true)
    expect(captured[0].bodyBuffer.includes(Buffer.from(`--${boundary1}--\r\n`))).toBe(true)
    expect(captured[0].bodyBuffer.includes(Buffer.from('name="description"\r\n\r\nlogo asset\r\n'))).toBe(true)
    expect(
      captured[0].bodyBuffer.includes(
        Buffer.from('name="file"; filename="logo.png"\r\nContent-Type: image/png\r\n\r\n'),
      ),
    ).toBe(true)
    expect(captured[0].bodyBuffer.includes(fileBytes)).toBe(true)
    expect(captured[0].headers['content-length']).toBe(String(captured[0].bodyBuffer.byteLength))
  })

  it('sends raw binary bytes with configured Content-Type or custom Content-Type override', async () => {
    const { captured } = mockHttpTransport({ statusCode: 200 })
    const rawBytes = Buffer.from([0x00, 0x11, 0x22, 0xfe, 0xff])

    await executeHttpCheck(
      {
        url: 'http://api.example.com/v1/bin',
        method: 'PUT',
        headers: {},
        requestBody: {
          mode: 'binary',
          fileName: 'payload.bin',
          contentType: 'application/octet-stream',
          data: rawBytes,
        },
        expectedStatusCode: 200,
        timeoutMs: 5000,
        responseTimeThresholdMs: 1000,
      },
      { dnsLookup: publicDnsLookup },
    )

    expect(captured[0].bodyBuffer.equals(rawBytes)).toBe(true)
    expect(captured[0].headers['content-type']).toBe('application/octet-stream')
    expect(captured[0].headers['content-length']).toBe('5')

    await executeHttpCheck(
      {
        url: 'http://api.example.com/v1/bin',
        method: 'PUT',
        headers: { 'Content-Type': 'image/webp' },
        requestBody: {
          mode: 'binary',
          fileName: 'img.webp',
          contentType: 'application/octet-stream',
          data: rawBytes,
        },
        expectedStatusCode: 200,
        timeoutMs: 5000,
        responseTimeThresholdMs: 1000,
      },
      { dnsLookup: publicDnsLookup },
    )
    expect(captured[1].headers['content-type']).toBe('image/webp')
  })

  it('rejects conflicting multipart boundary headers and payloads exceeding 64 KB', async () => {
    const conflict = createEndpointSchema.safeParse({
      name: 'Upload',
      url: 'https://api.example.com/v1/upload',
      method: 'POST',
      headers: [{ name: 'Content-Type', value: 'multipart/form-data; boundary=manual' }],
      requestBody: {
        mode: 'form_data',
        formData: [{ key: 'field', type: 'text', value: 'val' }],
      },
      intervalMinutes: 5,
    })
    expect(conflict.success).toBe(false)

    const nonMultipart = createEndpointSchema.safeParse({
      name: 'Upload',
      url: 'https://api.example.com/v1/upload',
      method: 'POST',
      headers: [{ name: 'Content-Type', value: 'application/json' }],
      requestBody: {
        mode: 'form_data',
        formData: [{ key: 'field', type: 'text', value: 'val' }],
      },
      intervalMinutes: 5,
    })
    expect(nonMultipart.success).toBe(false)

    const oversizedBinary = createEndpointSchema.safeParse({
      name: 'Too Large Binary',
      url: 'https://api.example.com/v1/bin',
      method: 'POST',
      requestBody: {
        mode: 'binary',
        binary: {
          fileName: 'big.bin',
          contentType: 'application/octet-stream',
          dataBase64: Buffer.alloc(65537, 1).toString('base64'),
        },
      },
      intervalMinutes: 5,
    })
    expect(oversizedBinary.success).toBe(false)

    const oversizedFormData = createEndpointSchema.safeParse({
      name: 'Too Large Form',
      url: 'https://api.example.com/v1/upload',
      method: 'POST',
      requestBody: {
        mode: 'form_data',
        formData: [
          {
            key: 'f1',
            type: 'file',
            fileName: 'a.bin',
            contentType: 'application/octet-stream',
            dataBase64: Buffer.alloc(40000, 1).toString('base64'),
          },
          {
            key: 'f2',
            type: 'file',
            fileName: 'b.bin',
            contentType: 'application/octet-stream',
            dataBase64: Buffer.alloc(30000, 2).toString('base64'),
          },
        ],
      },
      intervalMinutes: 5,
    })
    expect(oversizedFormData.success).toBe(false)

    const invalidBase64 = createEndpointSchema.safeParse({
      name: 'Bad Base64',
      url: 'https://api.example.com/v1/bin',
      method: 'POST',
      requestBody: {
        mode: 'binary',
        binary: {
          fileName: 'bad.bin',
          contentType: 'application/octet-stream',
          dataBase64: 'not-valid-base64!!!',
        },
      },
      intervalMinutes: 5,
    })
    expect(invalidBase64.success).toBe(false)

    // Direct executeHttpCheck also blocks conflicting boundary header
    mockHttpTransport({ statusCode: 200 })
    const execResult = await executeHttpCheck(
      {
        url: 'http://api.example.com/v1/upload',
        method: 'POST',
        headers: { 'Content-Type': 'multipart/form-data; boundary=stale' },
        requestBody: {
          mode: 'form_data',
          fields: [{ key: 'a', type: 'text', value: '1' }],
        },
        expectedStatusCode: 200,
        timeoutMs: 5000,
        responseTimeThresholdMs: 1000,
      },
      { dnsLookup: publicDnsLookup },
    )
    expect(execResult.outcome).toBe('failed')
    expect(execResult.errorCategory).toBe('config')
  })
})
