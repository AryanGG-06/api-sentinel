import { sanitizeDiagnosticText } from './diagnosticSanitizer'

export const MAX_FAILURE_RESPONSE_BODY_CAPTURE_BYTES = 8 * 1024
export const MAX_FAILURE_RESPONSE_BODY_EXCERPT_LENGTH = 2_000

const SENSITIVE_JSON_KEY =
  /(?:auth|cookie|secret|token|password|passwd|api[-_]?key|credential|email|phone|mobile|address|ssn|social.?security|card|payment|bank|account|user|customer|recipient|owner|name|ip(?:address)?|(?:^|[_-])id$|(?:user|customer|request|trace|correlation)id$)/i
const SENSITIVE_TEXT_FIELD =
  /(\b(?:authorization|cookie|set-cookie|access[_-]?token|refresh[_-]?token|id[_-]?token|token|secret|client[_-]?secret|password|passwd|api[_-]?key|credential|email|phone|mobile|address|ssn|card|account)\b\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^,;\r\n]+)/gi

function sanitizeJsonValue(value: unknown, knownSecrets: string[], depth = 0): unknown {
  if (depth >= 6) return '[TRUNCATED]'
  if (typeof value === 'string') return sanitizeDiagnosticText(value, knownSecrets, 400)
  if (Array.isArray(value)) {
    return value.slice(0, 12).map((item) => sanitizeJsonValue(item, knownSecrets, depth + 1))
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !SENSITIVE_JSON_KEY.test(key))
        .slice(0, 30)
        .map(([key, item]) => [
          sanitizeDiagnosticText(key, knownSecrets, 80),
          sanitizeJsonValue(item, knownSecrets, depth + 1),
        ]),
    )
  }
  return value
}

export function sanitizeFailureResponseBodyExcerpt(
  rawText: string,
  contentType: string | undefined,
  knownSecrets: string[],
  truncated: boolean,
): string | null {
  const mediaType = contentType?.split(';', 1)[0]?.trim().toLowerCase()
  if (!mediaType) return null

  if (mediaType === 'text/plain') {
    const text = rawText.replace(SENSITIVE_TEXT_FIELD, '$1[REDACTED]')
    return sanitizeDiagnosticText(
      truncated ? `${text} [excerpt truncated]` : text,
      knownSecrets,
      MAX_FAILURE_RESPONSE_BODY_EXCERPT_LENGTH,
    ) || null
  }

  if (
    mediaType !== 'application/json' &&
    !/^application\/[a-z0-9!#$&^_.+-]+\+json$/.test(mediaType)
  ) {
    return null
  }

  if (truncated) return null

  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (error) {
    if (error instanceof SyntaxError) return null
    throw error
  }

  return sanitizeDiagnosticText(
    JSON.stringify(sanitizeJsonValue(parsed, knownSecrets)),
    knownSecrets,
    MAX_FAILURE_RESPONSE_BODY_EXCERPT_LENGTH,
  ) || null
}
