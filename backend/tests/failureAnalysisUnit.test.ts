import crypto from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { parseEnv } from '../src/config/env'
import { classifyCheckOutcome } from '../src/services/healthClassification'
import { GeminiClient, GeminiTransportRequest } from '../src/services/geminiClient'
import { applyIncidentTransition, IncidentRepository } from '../src/services/incidentService'
import { encryptSecret } from '../src/utils/crypto'
import {
  buildSanitizedFailureEvidence,
  collectEndpointKnownSecrets,
  normalizeEndpointTarget,
  sanitizeDiagnosticText,
} from '../src/utils/diagnosticSanitizer'
import { sanitizeFailureResponseBodyExcerpt } from '../src/utils/responseBodySanitizer'
import { AiServiceError } from '../src/utils/errors'

const BASE_ENV: NodeJS.ProcessEnv = {
  NODE_ENV: 'test',
  PORT: '4000',
  FRONTEND_ORIGIN: 'http://localhost:8443',
  MONGODB_URI: 'mongodb://127.0.0.1:27017/api_sentinel_test',
  REDIS_URL: 'redis://127.0.0.1:6379',
  HEADER_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
}

describe('Gemini configuration parsing', () => {
  it('defaults Gemini AI analysis to disabled when unconfigured without failing startup', () => {
    const env = parseEnv({ ...BASE_ENV })
    expect(env.gemini).toEqual({
      enabled: false,
      apiKey: undefined,
      model: 'gemini-3.5-flash-lite',
      includeResponseBody: false,
      timeoutMs: 10000,
      rateLimitPerHour: 30,
    })
  })

  it('respects GEMINI_ENABLED=false even when GEMINI_API_KEY is present', () => {
    const env = parseEnv({
      ...BASE_ENV,
      GEMINI_ENABLED: 'false',
      GEMINI_API_KEY: 'AIzaTestSecretKey123456789012345',
    })
    expect(env.gemini?.enabled).toBe(false)
    expect(env.gemini?.apiKey).toBe('AIzaTestSecretKey123456789012345')
  })

  it('enables Gemini with custom model and timeout when GEMINI_ENABLED=true and key provided', () => {
    const env = parseEnv({
      ...BASE_ENV,
      GEMINI_ENABLED: 'true',
      GEMINI_API_KEY: 'AIzaTestSecretKey123456789012345',
      GEMINI_MODEL: 'gemini-2.5-pro',
      GEMINI_INCLUDE_RESPONSE_BODY: 'true',
      GEMINI_TIMEOUT_MS: '7500',
      GEMINI_RATE_LIMIT_PER_HOUR: '15',
    })
    expect(env.gemini).toEqual({
      enabled: true,
      apiKey: 'AIzaTestSecretKey123456789012345',
      model: 'gemini-2.5-pro',
      includeResponseBody: true,
      timeoutMs: 7500,
      rateLimitPerHour: 15,
    })
  })
})

describe('Diagnostic sanitization and normalization', () => {
  it('strips credentials, headers, cookies, JWTs, query tokens, emails, UUIDs, and known secrets', () => {
    const encryptionKey = crypto.randomBytes(32)
    const knownSecrets = collectEndpointKnownSecrets(
      {
        headers: [
          {
            name: 'Authorization',
            encryptedValue: encryptSecret('super-secret-bearer-token', encryptionKey),
            isSecret: true,
          },
          {
            name: 'X-Custom-Secret',
            encryptedValue: encryptSecret('my-custom-secret-val', encryptionKey),
            isSecret: true,
          },
        ],
        auth: {
          mode: 'static_bearer',
          encryptedBearerToken: encryptSecret('static-bearer-999', encryptionKey),
        },
        requestBody: {
          mode: 'urlencoded',
          urlencoded: [
            {
              id: '1',
              key: 'client_secret',
              isSecret: true,
              encryptedValue: encryptSecret('form-secret-abc', encryptionKey),
            },
          ],
        },
      },
      encryptionKey,
    )

    const raw =
      'Failed calling https://api.example.com/hook?api_key=leak123&token=tok456 ' +
      'with Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.sig1234 ' +
      'Cookie: session=abc123def user alice@example.com id 550e8400-e29b-41d4-a716-446655440000 ' +
      'echoed my-custom-secret-val and static-bearer-999 and form-secret-abc'

    const sanitized = sanitizeDiagnosticText(raw, knownSecrets, 600)
    expect(sanitized).not.toContain('leak123')
    expect(sanitized).not.toContain('tok456')
    expect(sanitized).not.toContain('eyJhbGciOiJIUzI1NiJ9')
    expect(sanitized).not.toContain('abc123def')
    expect(sanitized).not.toContain('alice@example.com')
    expect(sanitized).not.toContain('550e8400-e29b-41d4-a716-446655440000')
    expect(sanitized).not.toContain('my-custom-secret-val')
    expect(sanitized).not.toContain('static-bearer-999')
    expect(sanitized).not.toContain('form-secret-abc')
    expect(sanitized).toContain('[REDACTED_EMAIL]')
    expect(sanitized).toContain('[REDACTED_ID]')
  })

  it('normalizes URLs by stripping query parameters, userinfo, numeric IDs, and UUIDs', () => {
    expect(
      normalizeEndpointTarget(
        'https://user:pass@api.example.com/v1/users/98765/orders/550e8400-e29b-41d4-a716-446655440000?token=secret&email=a@b.com',
      ),
    ).toBe('https://api.example.com/v1/users/:id/orders/:uuid')
  })

  it('sanitizes JSON response excerpts and excludes unsupported or truncated bodies', () => {
    const body = sanitizeFailureResponseBodyExcerpt(
      JSON.stringify({
        error: 'Database timeout for person@example.com',
        access_token: 'sensitive-token',
      }),
      'application/json',
      [],
      false,
    )

    expect(body).toContain('Database timeout')
    expect(body).not.toContain('person@example.com')
    expect(body).not.toContain('sensitive-token')
    expect(
      sanitizeFailureResponseBodyExcerpt('<html>private</html>', 'text/html', [], false),
    ).toBeNull()
    expect(
      sanitizeFailureResponseBodyExcerpt('{"error":"partial"', 'application/json', [], true),
    ).toBeNull()

    const plainText = sanitizeFailureResponseBodyExcerpt(
      'password: super secret text, error: database timeout',
      'text/plain',
      [],
      true,
    )
    expect(plainText).not.toContain('super secret text')
    expect(plainText).toContain('database timeout')
    expect(plainText).toContain('[excerpt truncated]')
  })

  it('builds sanitized failure evidence without inventing history when no prior checks exist', () => {
    const { report, evidenceSummary } = buildSanitizedFailureEvidence({
      targetType: 'endpoint',
      targetId: 'ep-1',
      endpoint: {
        _id: 'ep-1' as never,
        name: 'Payments API for bob@example.com',
        url: 'https://payments.example.com/v1/charges/12345?secret=abc',
        method: 'POST',
        expectedStatusCode: 201,
        timeoutMs: 8000,
        responseTimeThresholdMs: 1000,
        auth: { mode: 'static_bearer' },
        latestCheck: {
          status: 'failed',
          checkedAt: new Date('2026-12-07T00:00:00Z'),
          statusCode: 502,
          responseTimeMs: 412,
          error: 'Expected status 201 but received 502',
          errorCategory: 'availability',
        },
      },
      triggerOrLatestCheck: {
        checkedAt: new Date('2026-12-07T00:00:00Z'),
        statusCode: 502,
        responseTimeMs: 412,
        outcome: 'failed',
        error: 'Expected status 201 but received 502',
        errorCategory: 'availability',
        sanitizedResponseBodyExcerpt: '{"error":"Gateway timeout"}',
      },
      recentChecks: [],
      knownSecrets: [],
      includeResponseBody: true,
    })

    expect(report.endpointName).toBe('Payments API for [REDACTED_EMAIL]')
    expect(report.endpointTarget).toBe('https://payments.example.com/v1/charges/:id')
    expect(report.history.available).toBe(false)
    expect(report.history.recentChecks).toEqual([])
    expect(report.history.patternSummary).toBe('No prior check history is available.')
    expect(evidenceSummary.historySampleCount).toBe(0)
    expect(report.failure.responseBodyExcerpt).toBe('{"error":"Gateway timeout"}')
    expect(evidenceSummary.responseBodyIncluded).toBe(true)
    expect(JSON.stringify(report)).not.toContain('secret=abc')
    expect(JSON.stringify(report)).not.toContain('bob@example.com')
  })
})

describe('GeminiClient behavior, validation, and error handling', () => {
  const sampleReport = buildSanitizedFailureEvidence({
    targetType: 'incident',
    targetId: 'inc-1',
    endpoint: {
      _id: 'ep-1' as never,
      name: 'Orders API',
      url: 'https://api.example.com/v1/orders',
      method: 'GET',
      expectedStatusCode: 200,
      timeoutMs: 10000,
      responseTimeThresholdMs: 1000,
      auth: { mode: 'none' },
      latestCheck: {
        status: 'failed',
        checkedAt: new Date('2026-12-07T00:00:00Z'),
        statusCode: 503,
        responseTimeMs: 250,
        error: 'Expected status 200 but received 503',
        errorCategory: 'availability',
      },
    },
    recentChecks: [],
    knownSecrets: [],
  }).report

  it('sends API key via x-goog-api-key header (not URL), wraps untrusted data, and strips HTML from response', async () => {
    let capturedReq: GeminiTransportRequest | null = null
    const client = new GeminiClient({
      apiKey: 'AIzaFakeTestKeyForUnitTests12345',
      model: 'gemini-3.5-flash-lite',
      timeoutMs: 5000,
      transport: async (req) => {
        capturedReq = req
        return {
          statusCode: 200,
          bodyText: JSON.stringify({
            candidates: [
              {
                finishReason: 'STOP',
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        summary: '<script>alert(1)</script>Endpoint returned HTTP 503.',
                        possibleExplanations: [
                          '<b>Upstream</b> service overload or maintenance.',
                        ],
                        suggestedDebuggingSteps: [
                          'Check upstream service health and recent deploys.',
                        ],
                        hypothesisDisclaimer: 'Only a rough guess.',
                      }),
                    },
                  ],
                },
              },
            ],
          }),
        }
      },
    })

    const result = await client.analyzeFailure(sampleReport)
    expect(capturedReq).not.toBeNull()
    expect(capturedReq!.url).not.toContain('AIzaFakeTestKeyForUnitTests12345')
    expect(capturedReq!.headers['x-goog-api-key']).toBe('AIzaFakeTestKeyForUnitTests12345')
    expect(capturedReq!.body).toContain('<untrusted_diagnostic_data>')

    expect(result.summary).not.toContain('<script>')
    expect(result.summary).toContain('Endpoint returned HTTP 503.')
    expect(result.possibleExplanations[0]).toBe('Upstream service overload or maintenance.')
    // Enforces explicit hypothesis disclaimer when model text omits "not confirmed"
    expect(result.hypothesisDisclaimer).toMatch(/hypotheses/i)
    expect(result.hypothesisDisclaimer).toMatch(/not confirmed root causes/i)
  })

  it('throws AI_NOT_CONFIGURED when API key is missing', async () => {
    const client = new GeminiClient({ model: 'gemini-3.5-flash-lite' })
    expect(client.isConfigured()).toBe(false)
    await expect(client.analyzeFailure(sampleReport)).rejects.toMatchObject({
      code: 'AI_NOT_CONFIGURED',
      statusCode: 503,
    })
  })

  it('surfaces timeouts, rate limits, auth failures, and malformed responses explicitly', async () => {
    const timeoutClient = new GeminiClient({
      apiKey: 'AIzaFakeTestKeyForUnitTests12345',
      timeoutMs: 2500,
      transport: async () => {
        throw new AiServiceError(504, 'AI_TIMEOUT', 'Gemini analysis timed out after 2500 ms.')
      },
    })

    await expect(timeoutClient.analyzeFailure(sampleReport)).rejects.toMatchObject({
      code: 'AI_TIMEOUT',
      statusCode: 504,
    })

    const rateLimitClient = new GeminiClient({
      apiKey: 'AIzaFakeTestKeyForUnitTests12345',
      transport: async () => ({ statusCode: 429, bodyText: '{}' }),
    })
    await expect(rateLimitClient.analyzeFailure(sampleReport)).rejects.toMatchObject({
      code: 'AI_PROVIDER_RATE_LIMITED',
      statusCode: 503,
    })

    const malformedClient = new GeminiClient({
      apiKey: 'AIzaFakeTestKeyForUnitTests12345',
      transport: async () => ({
        statusCode: 200,
        bodyText: JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'not-valid-json' }] } }],
        }),
      }),
    })
    await expect(malformedClient.analyzeFailure(sampleReport)).rejects.toMatchObject({
      code: 'AI_MALFORMED_RESPONSE',
      statusCode: 502,
    })

    const emptySchemaClient = new GeminiClient({
      apiKey: 'AIzaFakeTestKeyForUnitTests12345',
      transport: async () => ({
        statusCode: 200,
        bodyText: JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify({ summary: 'Only summary' }) }] } }],
        }),
      }),
    })
    await expect(emptySchemaClient.analyzeFailure(sampleReport)).rejects.toMatchObject({
      code: 'AI_MALFORMED_RESPONSE',
      statusCode: 502,
    })
  })

  it('reports an actionable error when Gemini does not recognize the configured model', async () => {
    const client = new GeminiClient({
      apiKey: 'AIzaFakeTestKeyForUnitTests12345',
      model: 'retired-model',
      transport: async () => ({ statusCode: 404, bodyText: '{}' }),
    })

    await expect(client.analyzeFailure(sampleReport)).rejects.toMatchObject({
      code: 'AI_MODEL_NOT_FOUND',
      statusCode: 502,
      message: expect.stringContaining('Check GEMINI_MODEL'),
    })
  })

  it('keeps deterministic failure detection and incident opening independent of Gemini', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)

    const outcome = classifyCheckOutcome({
      expectedStatusCode: 200,
      responseTimeThresholdMs: 1000,
      statusCode: 500,
      responseTimeMs: 120,
    })
    expect(outcome).toEqual({
      outcome: 'failed',
      error: 'Expected status 200 but received 500',
    })

    const incidents: Array<{ id: string }> = []
    const repo: IncidentRepository = {
      async findOpenByEndpoint() {
        return null
      },
      async createOpenIncident() {
        incidents.push({ id: 'inc-1' })
        return { id: 'inc-1' }
      },
      async incrementOpenIncident() {},
      async resolveOpenIncident() {},
    }

    const transition = await applyIncidentTransition(
      {
        endpointId: 'ep-1',
        endpointName: 'Orders API',
        endpointUrl: 'https://api.example.com/orders',
        previousConsecutiveFailures: 1,
        outcome: outcome.outcome,
        checkedAt: new Date(),
        error: outcome.error,
      },
      repo,
    )
    expect(transition.incidentAction).toBe('opened')
    expect(incidents).toHaveLength(1)
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})
