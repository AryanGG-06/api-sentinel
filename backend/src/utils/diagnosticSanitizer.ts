import crypto from 'node:crypto'
import { AuthCredentialDocument } from '../models/AuthCredential'
import { CheckResultDocument } from '../models/CheckResult'
import { EndpointDocument } from '../models/Endpoint'
import { IncidentDocument } from '../models/Incident'
import {
  CheckErrorCategory,
  CheckOutcome,
  CredentialAuthStatus,
  EndpointAuthMode,
  HttpMethod,
  IncidentCategory,
} from '../types/monitoring'
import { decryptSecret, isSensitiveHeaderName } from './crypto'
import { redactSecrets } from './logger'

export interface SanitizedRecentCheckEntry {
  checkedAt: string
  outcome: CheckOutcome
  statusCode: number | null
  responseTimeMs: number | null
  errorCategory: CheckErrorCategory | null
  sanitizedError: string | null
}

export interface SanitizedFailureReport {
  endpointName: string
  endpointTarget: string
  method: HttpMethod
  expectedStatusCode: number
  timeoutMs: number
  responseTimeThresholdMs: number
  authMode: EndpointAuthMode
  credentialStatus: CredentialAuthStatus | null
  failure: {
    source: 'incident' | 'endpoint_check'
    statusCode: number | null
    responseTimeMs: number | null
    errorCategory: CheckErrorCategory | null
    sanitizedError: string
    checkedAt: string | null
    incidentStatus?: 'open' | 'resolved'
    incidentCategory?: IncidentCategory
    failedChecksCount?: number
    durationMs?: number | null
    responseBodyExcerpt?: string
  }
  history: {
    available: boolean
    sampleCount: number
    operationalCount: number
    degradedCount: number
    failedCount: number
    patternSummary: string
    recentChecks: SanitizedRecentCheckEntry[]
  }
}

export interface EvidenceSummaryDTO {
  endpointLabel: string
  method: HttpMethod
  statusCode: number | null
  responseTimeMs: number | null
  errorCategory: CheckErrorCategory | null
  sanitizedError: string | null
  historySampleCount: number
  patternSummary: string
  responseBodyIncluded: boolean
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const EMAIL_SEGMENT_REGEX = /^[^@\s]+@[^@\s]+\.[^@\s]+$/
const LONG_HEX_REGEX = /^[0-9a-f]{16,}$/i
const LONG_TOKEN_REGEX = /^[A-Za-z0-9_-]{24,}$/

function safeDecrypt(encrypted: string | null | undefined, key: Buffer): string | null {
  if (!encrypted) return null
  try {
    const val = decryptSecret(encrypted, key)
    return val.length > 0 ? val : null
  } catch {
    return null
  }
}

/**
 * Extracts endpoint/credential secret strings solely to scrub accidental echoes from error text.
 * Extracted values are never logged or sent to external providers.
 */
export function collectEndpointKnownSecrets(
  endpoint: Pick<EndpointDocument, 'headers' | 'auth' | 'requestBody'>,
  encryptionKey: Buffer,
  credential?: Pick<
    AuthCredentialDocument,
    'encryptedAccessToken' | 'encryptedRefreshToken' | 'encryptedClientSecret'
  > | null,
): string[] {
  const secrets = new Set<string>()

  for (const header of endpoint.headers ?? []) {
    if (header.isSecret || isSensitiveHeaderName(header.name)) {
      const value = safeDecrypt(header.encryptedValue, encryptionKey)
      if (value && value.length >= 4) secrets.add(value)
    }
  }

  if (endpoint.auth?.mode === 'static_bearer') {
    const token = safeDecrypt(endpoint.auth.encryptedBearerToken, encryptionKey)
    if (token && token.length >= 4) secrets.add(token)
  }

  if (credential) {
    for (const val of [
      safeDecrypt(credential.encryptedAccessToken, encryptionKey),
      safeDecrypt(credential.encryptedRefreshToken, encryptionKey),
      safeDecrypt(credential.encryptedClientSecret, encryptionKey),
    ]) {
      if (val && val.length >= 4) secrets.add(val)
    }
  }

  if (endpoint.requestBody?.mode === 'form_data') {
    for (const field of endpoint.requestBody.formData ?? []) {
      if (field.isSecret && field.type === 'text') {
        const val = safeDecrypt(field.encryptedValue, encryptionKey)
        if (val && val.length >= 4) secrets.add(val)
      }
    }
  } else if (endpoint.requestBody?.mode === 'urlencoded') {
    for (const field of endpoint.requestBody.urlencoded ?? []) {
      if (field.isSecret) {
        const val = safeDecrypt(field.encryptedValue, encryptionKey)
        if (val && val.length >= 4) secrets.add(val)
      }
    }
  }

  return Array.from(secrets)
}

export function sanitizeDiagnosticText(
  rawText: string,
  knownSecrets: Array<string | null | undefined> = [],
  maxLength = 400,
): string {
  const normalizedWhitespace = rawText
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  if (!normalizedWhitespace) return ''

  let out = redactSecrets(normalizedWhitespace, knownSecrets)
    .replace(/\b(Basic|Token|ApiKey)\s+[A-Za-z0-9+/=._-]{6,}/gi, '$1 [REDACTED]')
    .replace(
      /\b(authorization|proxy-authorization|cookie|set-cookie|x-api-key|api-key|x-auth-token|x-goog-api-key)\s*[:=]\s*[^\s,;]+/gi,
      '$1: [REDACTED]',
    )
    .replace(
      /([?&;,\s]|^)((?:api[_-]?key|apikey|token|access[_-]?token|refresh[_-]?token|id[_-]?token|secret|client[_-]?secret|password|passwd|pwd|auth|session(?:id)?|sid|sig|signature|key|code|email|phone|ssn)=)[^&\s"',;]+/gi,
      '$1$2[REDACTED]',
    )
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g, '[REDACTED_JWT]')
    .replace(
      /\b(?:AIza[0-9A-Za-z_-]{20,}|(?:sk|pk)_(?:live|test)_[0-9A-Za-z]{16,}|sk-[0-9A-Za-z_-]{16,}|gh[pousr]_[0-9A-Za-z]{20,}|xox[baprs]-[0-9A-Za-z-]{10,}|AKIA[0-9A-Z]{16})\b/g,
      '[REDACTED_KEY]',
    )
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[REDACTED_EMAIL]')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '[REDACTED_ID]')
    .replace(/\b(?=[A-Za-z0-9_-]{32,}\b)(?=.*\d)(?=.*[A-Za-z])[A-Za-z0-9_-]{32,}\b/g, '[REDACTED_TOKEN]')

  if (out.length > maxLength) {
    out = `${out.slice(0, Math.max(0, maxLength - 3)).trimEnd()}...`
  }

  return out
}

export function normalizeEndpointTarget(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  if (!trimmed) return 'unknown-endpoint'

  try {
    const parsed = new URL(trimmed)
    const normalizedSegments = parsed.pathname
      .split('/')
      .map((segment) => {
        if (!segment) return ''
        if (UUID_REGEX.test(segment)) return ':uuid'
        if (EMAIL_SEGMENT_REGEX.test(segment)) return ':email'
        if (/^\d{2,}$/.test(segment)) return ':id'
        if (LONG_HEX_REGEX.test(segment) || LONG_TOKEN_REGEX.test(segment)) return ':token'
        return sanitizeDiagnosticText(segment, [], 64)
      })
      .join('/')

    const cleanPath = normalizedSegments || '/'
    return `${parsed.protocol}//${parsed.host}${cleanPath}`
  } catch {
    return sanitizeDiagnosticText(trimmed.split('?')[0] ?? trimmed, [], 200)
  }
}

function summarizeHistoryPattern(
  recentChecks: SanitizedRecentCheckEntry[],
): {
  operationalCount: number
  degradedCount: number
  failedCount: number
  patternSummary: string
} {
  if (recentChecks.length === 0) {
    return {
      operationalCount: 0,
      degradedCount: 0,
      failedCount: 0,
      patternSummary: 'No prior check history is available.',
    }
  }

  let operationalCount = 0
  let degradedCount = 0
  let failedCount = 0
  for (const check of recentChecks) {
    if (check.outcome === 'operational') operationalCount += 1
    else if (check.outcome === 'degraded') degradedCount += 1
    else failedCount += 1
  }

  let consecutiveRecentFailures = 0
  for (const check of recentChecks) {
    if (check.outcome === 'failed') consecutiveRecentFailures += 1
    else break
  }

  const parts: string[] = [
    `${recentChecks.length} recent check${recentChecks.length === 1 ? '' : 's'} (${failedCount} failed, ${degradedCount} degraded, ${operationalCount} operational)`,
  ]

  if (consecutiveRecentFailures > 0 && consecutiveRecentFailures < recentChecks.length) {
    const prior = recentChecks[consecutiveRecentFailures]
    parts.push(`latest streak of ${consecutiveRecentFailures} failure(s) after ${prior.outcome} check`)
  } else if (consecutiveRecentFailures === recentChecks.length) {
    parts.push(`all ${consecutiveRecentFailures} recorded checks in window failed`)
  }

  return {
    operationalCount,
    degradedCount,
    failedCount,
    patternSummary: parts.join('; '),
  }
}

export function buildSanitizedFailureEvidence(params: {
  targetType: 'incident' | 'endpoint'
  targetId: string
  endpoint: Pick<
    EndpointDocument,
    | '_id'
    | 'name'
    | 'url'
    | 'method'
    | 'expectedStatusCode'
    | 'timeoutMs'
    | 'responseTimeThresholdMs'
    | 'auth'
    | 'latestCheck'
  >
  incident?: Pick<
    IncidentDocument,
    | '_id'
    | 'status'
    | 'category'
    | 'openedAt'
    | 'resolvedAt'
    | 'durationMs'
    | 'failedChecksCount'
    | 'lastFailureReason'
  > | null
  triggerOrLatestCheck?: Pick<
    CheckResultDocument,
    'checkedAt' | 'statusCode' | 'responseTimeMs' | 'outcome' | 'error' | 'errorCategory'
    | 'sanitizedResponseBodyExcerpt'
  > | null
  recentChecks: Array<
    Pick<
      CheckResultDocument,
      'checkedAt' | 'statusCode' | 'responseTimeMs' | 'outcome' | 'error' | 'errorCategory'
    >
  >
  knownSecrets: string[]
  includeResponseBody?: boolean
  credentialStatus?: CredentialAuthStatus | null
}): {
  report: SanitizedFailureReport
  evidenceSummary: EvidenceSummaryDTO
  evidenceHash: string
} {
  const {
    targetType,
    targetId,
    endpoint,
    incident,
    triggerOrLatestCheck,
    recentChecks,
    knownSecrets,
    includeResponseBody = false,
    credentialStatus = null,
  } = params

  const sanitizedName = sanitizeDiagnosticText(endpoint.name, knownSecrets, 120) || 'Monitored endpoint'
  const endpointTarget = normalizeEndpointTarget(endpoint.url)

  const sanitizedHistory: SanitizedRecentCheckEntry[] = recentChecks.slice(0, 10).map((check) => ({
    checkedAt: new Date(check.checkedAt).toISOString(),
    outcome: check.outcome,
    statusCode: check.statusCode ?? null,
    responseTimeMs: check.responseTimeMs ?? null,
    errorCategory: check.errorCategory ?? null,
    sanitizedError: check.error ? sanitizeDiagnosticText(check.error, knownSecrets, 300) : null,
  }))

  const historySummary = summarizeHistoryPattern(sanitizedHistory)

  const latestFailedInHistory = sanitizedHistory.find((c) => c.outcome === 'failed') ?? null

  const effectiveStatusCode =
    triggerOrLatestCheck?.statusCode ??
    (targetType === 'endpoint' ? endpoint.latestCheck?.statusCode ?? null : latestFailedInHistory?.statusCode ?? null)

  const effectiveResponseTimeMs =
    triggerOrLatestCheck?.responseTimeMs ??
    (targetType === 'endpoint'
      ? endpoint.latestCheck?.responseTimeMs ?? null
      : latestFailedInHistory?.responseTimeMs ?? null)

  const effectiveErrorCategory: CheckErrorCategory | null =
    triggerOrLatestCheck?.errorCategory ??
    (targetType === 'endpoint'
      ? endpoint.latestCheck?.errorCategory ?? null
      : incident?.category === 'auth'
        ? 'auth'
        : latestFailedInHistory?.errorCategory ?? null)

  const rawError =
    incident?.lastFailureReason ??
    triggerOrLatestCheck?.error ??
    endpoint.latestCheck?.error ??
    'Health check failed'
  const sanitizedError =
    sanitizeDiagnosticText(rawError, knownSecrets, 400) || 'Health check failed'
  const responseBodyExcerpt =
    includeResponseBody && triggerOrLatestCheck?.sanitizedResponseBodyExcerpt
      ? sanitizeDiagnosticText(triggerOrLatestCheck.sanitizedResponseBodyExcerpt, knownSecrets, 1800) ||
        undefined
      : undefined

  const effectiveCheckedAt =
    triggerOrLatestCheck?.checkedAt
      ? new Date(triggerOrLatestCheck.checkedAt).toISOString()
      : endpoint.latestCheck?.checkedAt
        ? new Date(endpoint.latestCheck.checkedAt).toISOString()
        : incident?.openedAt
          ? new Date(incident.openedAt).toISOString()
          : null

  const report: SanitizedFailureReport = {
    endpointName: sanitizedName,
    endpointTarget,
    method: endpoint.method,
    expectedStatusCode: endpoint.expectedStatusCode,
    timeoutMs: endpoint.timeoutMs,
    responseTimeThresholdMs: endpoint.responseTimeThresholdMs,
    authMode: endpoint.auth?.mode ?? 'none',
    credentialStatus: endpoint.auth?.mode === 'refresh_token' ? credentialStatus : null,
    failure: {
      source: targetType === 'incident' ? 'incident' : 'endpoint_check',
      statusCode: effectiveStatusCode,
      responseTimeMs: effectiveResponseTimeMs,
      errorCategory: effectiveErrorCategory,
      sanitizedError,
      checkedAt: effectiveCheckedAt,
      ...(incident
        ? {
            incidentStatus: incident.status,
            incidentCategory: incident.category ?? 'availability',
            failedChecksCount: incident.failedChecksCount,
            durationMs: incident.durationMs,
          }
        : {}),
      ...(responseBodyExcerpt ? { responseBodyExcerpt } : {}),
    },
    history: {
      available: sanitizedHistory.length > 0,
      sampleCount: sanitizedHistory.length,
      operationalCount: historySummary.operationalCount,
      degradedCount: historySummary.degradedCount,
      failedCount: historySummary.failedCount,
      patternSummary: historySummary.patternSummary,
      recentChecks: sanitizedHistory,
    },
  }

  const evidenceSummary: EvidenceSummaryDTO = {
    endpointLabel: `${sanitizedName} (${endpointTarget})`,
    method: endpoint.method,
    statusCode: effectiveStatusCode,
    responseTimeMs: effectiveResponseTimeMs,
    errorCategory: effectiveErrorCategory,
    sanitizedError,
    historySampleCount: sanitizedHistory.length,
    patternSummary: historySummary.patternSummary,
    responseBodyIncluded: Boolean(responseBodyExcerpt),
  }

  // Hash stable failure symptoms so consecutive identical failures reuse cached AI output
  const canonicalSignature = JSON.stringify({
    targetType,
    targetId,
    endpointTarget,
    method: endpoint.method,
    expectedStatusCode: endpoint.expectedStatusCode,
    authMode: report.authMode,
    credentialStatus: report.credentialStatus,
    statusCode: effectiveStatusCode,
    errorCategory: effectiveErrorCategory,
    sanitizedError,
    responseBodyExcerpt: responseBodyExcerpt ?? null,
    incidentStatus: incident?.status ?? null,
    historyPattern:
      sanitizedHistory.length > 0
        ? `${historySummary.failedCount > 0 ? 'has_failures' : 'no_failures'}:${historySummary.operationalCount > 0 ? 'had_ok' : 'no_ok'}`
        : 'none',
  })
  const evidenceHash = crypto.createHash('sha256').update(canonicalSignature).digest('hex')

  return { report, evidenceSummary, evidenceHash }
}
