import { CheckOutcome } from '../types/monitoring'

export interface ClassifyCheckInput {
  expectedStatusCode: number
  responseTimeThresholdMs: number
  statusCode: number | null
  responseTimeMs: number | null
  error?: string | null
}

/**
 * Classifies an endpoint check outcome according to API Sentinel MVP rules:
 * - `failed`: request threw an error, timed out, was blocked by SSRF, or returned a status code !== expectedStatusCode
 * - `degraded`: returned expectedStatusCode, but responseTimeMs > responseTimeThresholdMs
 * - `operational`: returned expectedStatusCode and responseTimeMs <= responseTimeThresholdMs
 */
export function classifyCheckOutcome(input: ClassifyCheckInput): {
  outcome: CheckOutcome
  error: string | null
} {
  if (input.error) {
    return {
      outcome: 'failed',
      error: input.error.slice(0, 500),
    }
  }

  if (input.statusCode === null || input.responseTimeMs === null) {
    return {
      outcome: 'failed',
      error: 'Request did not produce a valid HTTP response',
    }
  }

  if (input.statusCode !== input.expectedStatusCode) {
    return {
      outcome: 'failed',
      error: `Expected status ${input.expectedStatusCode} but received ${input.statusCode}`,
    }
  }

  if (input.responseTimeMs > input.responseTimeThresholdMs) {
    return {
      outcome: 'degraded',
      error: null,
    }
  }

  return {
    outcome: 'operational',
    error: null,
  }
}
