import { describe, expect, it } from 'vitest'
import { classifyCheckOutcome } from '../src/services/healthClassification'

describe('health classification', () => {
  it('marks operational when expected status is returned within threshold', () => {
    expect(
      classifyCheckOutcome({
        expectedStatusCode: 200,
        responseTimeThresholdMs: 1000,
        statusCode: 200,
        responseTimeMs: 250,
      }),
    ).toEqual({ outcome: 'operational', error: null })

    // Exact boundary is operational
    expect(
      classifyCheckOutcome({
        expectedStatusCode: 204,
        responseTimeThresholdMs: 500,
        statusCode: 204,
        responseTimeMs: 500,
      }),
    ).toEqual({ outcome: 'operational', error: null })
  })

  it('marks degraded when expected status is returned above threshold', () => {
    expect(
      classifyCheckOutcome({
        expectedStatusCode: 200,
        responseTimeThresholdMs: 1000,
        statusCode: 200,
        responseTimeMs: 1001,
      }),
    ).toEqual({ outcome: 'degraded', error: null })
  })

  it('marks failed when status code does not match expected status', () => {
    const result = classifyCheckOutcome({
      expectedStatusCode: 200,
      responseTimeThresholdMs: 1000,
      statusCode: 503,
      responseTimeMs: 120,
    })
    expect(result.outcome).toBe('failed')
    expect(result.error).toContain('Expected status 200 but received 503')
  })

  it('marks failed on timeout, network error, or SSRF error', () => {
    const result = classifyCheckOutcome({
      expectedStatusCode: 200,
      responseTimeThresholdMs: 1000,
      statusCode: null,
      responseTimeMs: null,
      error: 'Request timed out after 10000 ms',
    })
    expect(result).toEqual({
      outcome: 'failed',
      error: 'Request timed out after 10000 ms',
    })
  })
})
