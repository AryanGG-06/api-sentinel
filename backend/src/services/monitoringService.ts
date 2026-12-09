import { CheckResultModel } from '../models/CheckResult'
import { EndpointModel } from '../models/Endpoint'
import { CheckErrorCategory, CheckExecutionResult } from '../types/monitoring'
import { decryptSecret } from '../utils/crypto'
import { collectEndpointKnownSecrets } from '../utils/diagnosticSanitizer'
import { logger, redactSecrets } from '../utils/logger'
import {
  AuthTokenService,
  ReauthorizationRequiredError,
  TransientTokenRefreshError,
} from './authTokenService'
import {
  decryptHeadersForExecution,
  decryptRequestBodyForExecution,
} from './endpointSerializer'
import { executeHttpCheck } from './httpCheckService'
import { applyIncidentTransition } from './incidentService'

function setAuthorizationHeader(
  headers: Record<string, string>,
  bearerToken: string,
  tokenType = 'Bearer',
): Record<string, string> {
  const next: Record<string, string> = {}
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === 'authorization') continue
    next[key] = value
  }
  next.Authorization = `${tokenType || 'Bearer'} ${bearerToken}`
  return next
}

export async function runEndpointCheck(
  endpointId: string,
  encryptionKey: Buffer,
  options: {
    authTokenService?: AuthTokenService
    captureFailureResponseBody?: boolean
  } = {},
): Promise<{ skipped: boolean; outcome?: string; reason?: string }> {
  const endpoint = await EndpointModel.findById(endpointId)
  if (!endpoint) {
    logger.warn('Skipping check for deleted endpoint', { endpointId })
    return { skipped: true, reason: 'deleted' }
  }

  if (!endpoint.workspaceId) {
    logger.warn('Skipping check for unmigrated endpoint missing workspaceId; run migrate:legacy-workspace', {
      endpointId,
    })
    return { skipped: true, reason: 'missing_workspace' }
  }

  if (!endpoint.enabled) {
    logger.info('Skipping check for paused endpoint', { endpointId })
    return { skipped: true, reason: 'paused' }
  }

  const authTokenService = options.authTokenService ?? new AuthTokenService(encryptionKey)
  const baseHeaders = decryptHeadersForExecution(endpoint.headers, encryptionKey)
  const { requestBody: resolvedRequestBody, secrets: bodySecrets } = decryptRequestBodyForExecution(
    endpoint,
    encryptionKey,
  )
  const responseBodySecrets = [
    ...bodySecrets,
    ...collectEndpointKnownSecrets(endpoint, encryptionKey),
  ]
  const authMode = endpoint.auth?.mode ?? 'none'

  let checkResult: CheckExecutionResult | null = null
  let isPermanentAuthFailure = false
  let authFailureCategory: Extract<CheckErrorCategory, 'auth' | 'config'> | null = null
  let authFailureMessage: string | null = null

  if (authMode === 'none') {
    checkResult = await executeHttpCheck({
      url: endpoint.url,
      method: endpoint.method,
      headers: baseHeaders,
      body: endpoint.body,
      bodyFormat: endpoint.bodyFormat ?? 'none',
      requestBody: resolvedRequestBody,
      secretValues: responseBodySecrets,
      expectedStatusCode: endpoint.expectedStatusCode,
      timeoutMs: endpoint.timeoutMs,
      responseTimeThresholdMs: endpoint.responseTimeThresholdMs,
      captureFailureResponseBody: options.captureFailureResponseBody,
    })
  } else if (authMode === 'static_bearer') {
    if (!endpoint.auth?.encryptedBearerToken) {
      authFailureCategory = 'config'
      authFailureMessage = 'Static bearer token is missing; update endpoint authentication settings'
      isPermanentAuthFailure = true
    } else {
      const bearerToken = decryptSecret(endpoint.auth.encryptedBearerToken, encryptionKey)
      const headers = setAuthorizationHeader(baseHeaders, bearerToken)
      checkResult = await executeHttpCheck({
        url: endpoint.url,
        method: endpoint.method,
        headers,
        body: endpoint.body,
        bodyFormat: endpoint.bodyFormat ?? 'none',
        requestBody: resolvedRequestBody,
        secretValues: responseBodySecrets,
        expectedStatusCode: endpoint.expectedStatusCode,
        timeoutMs: endpoint.timeoutMs,
        responseTimeThresholdMs: endpoint.responseTimeThresholdMs,
        captureFailureResponseBody: options.captureFailureResponseBody,
      })
    }
  } else if (authMode === 'refresh_token') {
    const credentialId = endpoint.auth?.credentialId ? String(endpoint.auth.credentialId) : null
    if (!credentialId) {
      authFailureCategory = 'config'
      authFailureMessage = 'Refreshable auth credential is missing; reauthorization required'
      isPermanentAuthFailure = true
    } else {
      try {
        const acquired = await authTokenService.getAccessTokenForCredential(credentialId, {
          timeoutMs: endpoint.timeoutMs,
        })
        let headers = setAuthorizationHeader(
          baseHeaders,
          acquired.accessToken,
          acquired.tokenType,
        )
        checkResult = await executeHttpCheck({
          url: endpoint.url,
          method: endpoint.method,
          headers,
          body: endpoint.body,
          bodyFormat: endpoint.bodyFormat ?? 'none',
          requestBody: resolvedRequestBody,
          secretValues: responseBodySecrets,
          expectedStatusCode: endpoint.expectedStatusCode,
          timeoutMs: endpoint.timeoutMs,
          responseTimeThresholdMs: endpoint.responseTimeThresholdMs,
          captureFailureResponseBody: options.captureFailureResponseBody,
        })

        // If a cached access token was rejected with 401 (revoked early or clock skew), refresh once and retry
        if (
          checkResult.statusCode === 401 &&
          endpoint.expectedStatusCode !== 401 &&
          acquired.usedCachedToken
        ) {
          const refreshed = await authTokenService.getAccessTokenForCredential(credentialId, {
            forceRefresh: true,
            timeoutMs: endpoint.timeoutMs,
          })
          headers = setAuthorizationHeader(
            baseHeaders,
            refreshed.accessToken,
            refreshed.tokenType,
          )
          checkResult = await executeHttpCheck({
            url: endpoint.url,
            method: endpoint.method,
            headers,
            body: endpoint.body,
            bodyFormat: endpoint.bodyFormat ?? 'none',
            requestBody: resolvedRequestBody,
            secretValues: responseBodySecrets,
            expectedStatusCode: endpoint.expectedStatusCode,
            timeoutMs: endpoint.timeoutMs,
            responseTimeThresholdMs: endpoint.responseTimeThresholdMs,
            captureFailureResponseBody: options.captureFailureResponseBody,
          })
        }
      } catch (err) {
        if (err instanceof ReauthorizationRequiredError) {
          isPermanentAuthFailure = true
          authFailureCategory = err.errorCategory
          authFailureMessage = redactSecrets(err.message)
        } else if (err instanceof TransientTokenRefreshError) {
          isPermanentAuthFailure = false
          authFailureCategory = 'auth'
          authFailureMessage = redactSecrets(err.message)
        } else {
          isPermanentAuthFailure = false
          authFailureCategory = 'auth'
          authFailureMessage = redactSecrets(
            err instanceof Error ? err.message : 'Authentication error during check',
          )
        }
      }
    }
  }

  // Stop authenticated checks cleanly without writing duplicate failed CheckResults/Incidents
  if (isPermanentAuthFailure && authFailureCategory && authFailureMessage) {
    const alreadyInAuthFailureState =
      endpoint.latestCheck?.status === 'failed' &&
      (endpoint.latestCheck?.errorCategory === 'auth' || endpoint.latestCheck?.errorCategory === 'config')

    if (alreadyInAuthFailureState) {
      logger.info('Skipping check for endpoint awaiting reauthorization', {
        endpointId: String(endpoint._id),
      })
      return { skipped: true, reason: 'reauthorization_required' }
    }

    checkResult = {
      checkedAt: new Date(),
      statusCode: null,
      responseTimeMs: null,
      outcome: 'failed',
      error: authFailureMessage.slice(0, 500),
      errorCategory: authFailureCategory,
    }
  } else if (!checkResult && authFailureCategory && authFailureMessage) {
    checkResult = {
      checkedAt: new Date(),
      statusCode: null,
      responseTimeMs: null,
      outcome: 'failed',
      error: authFailureMessage.slice(0, 500),
      errorCategory: authFailureCategory,
    }
  }

  if (!checkResult) {
    return { skipped: true, reason: 'no_result' }
  }

  const savedCheck = await CheckResultModel.create({
    workspaceId: endpoint.workspaceId,
    endpointId: endpoint._id,
    checkedAt: checkResult.checkedAt,
    statusCode: checkResult.statusCode,
    responseTimeMs: checkResult.responseTimeMs,
    outcome: checkResult.outcome,
    error: checkResult.error,
    errorCategory: checkResult.errorCategory ?? null,
    sanitizedResponseBodyExcerpt: checkResult.sanitizedResponseBodyExcerpt ?? null,
  })

  const transition = await applyIncidentTransition({
    workspaceId: endpoint.workspaceId,
    endpointId: endpoint._id,
    endpointName: endpoint.name,
    endpointUrl: endpoint.url,
    previousConsecutiveFailures: endpoint.consecutiveFailures,
    outcome: checkResult.outcome,
    checkedAt: checkResult.checkedAt,
    error: checkResult.error,
    errorCategory: checkResult.errorCategory ?? null,
    isPermanentAuthFailure,
    checkId: savedCheck._id,
  })

  await EndpointModel.updateOne(
    { _id: endpoint._id, workspaceId: endpoint.workspaceId },
    {
      $set: {
        consecutiveFailures: transition.consecutiveFailures,
        latestCheck: {
          status: checkResult.outcome,
          checkedAt: checkResult.checkedAt,
          statusCode: checkResult.statusCode,
          responseTimeMs: checkResult.responseTimeMs,
          error: checkResult.error,
          errorCategory: checkResult.errorCategory ?? null,
        },
      },
    },
  )

  logger.info('Completed endpoint check', {
    endpointId: String(endpoint._id),
    endpointName: endpoint.name,
    outcome: checkResult.outcome,
    errorCategory: checkResult.errorCategory ?? null,
    statusCode: checkResult.statusCode,
    responseTimeMs: checkResult.responseTimeMs,
    incidentAction: transition.incidentAction,
  })

  return { skipped: false, outcome: checkResult.outcome }
}
