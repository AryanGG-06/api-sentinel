const REDACTED_KEYS = new Set([
  'headers',
  'decryptedheaders',
  'encryptedvalue',
  'encrypteddata',
  'database64',
  'encryptedbearertoken',
  'encryptedaccesstoken',
  'encryptedrefreshtoken',
  'encryptedclientsecret',
  'authorization',
  'x-api-key',
  'devapikey',
  'headerencryptionkey',
  'mongodburi',
  'redisurl',
  'connectionstring',
  'password',
  'confirmpassword',
  'passwordhash',
  'secret',
  'sessionsecret',
  'sessiontoken',
  'invitetoken',
  'inviteurl',
  'tokenhash',
  'cookie',
  'set-cookie',
  'token',
  'bearertoken',
  'accesstoken',
  'access_token',
  'refreshtoken',
  'refresh_token',
  'clientsecret',
  'client_secret',
  'geminiapikey',
  'gemini_api_key',
  'x-goog-api-key',
])

const SENSITIVE_KEY_PATTERN =
  /(?:token|secret|password|authorization|credential|api[-_]?key|encryptedvalue|connectionstring|cookie|inviteurl)/i

function isSensitiveKey(key: string): boolean {
  const lower = key.toLowerCase()
  return REDACTED_KEYS.has(lower) || SENSITIVE_KEY_PATTERN.test(lower)
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function redactSecrets(text: string, knownSecrets: Array<string | null | undefined> = []): string {
  let out = text
    .replace(/(mongodb(?:\+srv)?|rediss?):\/\/[^@\s]+@/gi, '$1://[REDACTED]@')
    .replace(/(Bearer\s+)[^\s"',;]+/gi, '$1[REDACTED]')
    .replace(/([?&]invite=)[^&\s"']+/gi, '$1[REDACTED]')
    .replace(/(\/invitations\/token\/)[^\s/?#"']+/gi, '$1[REDACTED]')
    .replace(/((?:refresh_token|access_token|client_secret|bearer_token)=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(
      /("(?:access_token|refresh_token|client_secret|bearerToken|refreshToken|accessToken|clientSecret|geminiApiKey)"\s*:\s*")[^"]*(")/gi,
      '$1[REDACTED]$2',
    )
    .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, '[REDACTED]')
    .replace(/([?&]key=)[^&\s"']+/gi, '$1[REDACTED]')

  for (const secret of knownSecrets) {
    if (typeof secret === 'string' && secret.length > 0) {
      out = out.replace(new RegExp(escapeRegExp(secret), 'g'), '[REDACTED]')
    }
  }

  return out
}

function sanitizeValue(value: unknown, depth = 0): unknown {
  if (depth > 4 || value === null || value === undefined) return value
  if (typeof value === 'string') return redactSecrets(value)
  if (typeof value !== 'object') return value
  if (value instanceof Error) {
    return { name: value.name, message: redactSecrets(value.message) }
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item, depth + 1))
  }

  const out: Record<string, unknown> = {}
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (isSensitiveKey(key)) {
      out[key] = '[REDACTED]'
    } else {
      out[key] = sanitizeValue(val, depth + 1)
    }
  }
  return out
}

function writeLog(level: 'INFO' | 'WARN' | 'ERROR', message: string, meta?: Record<string, unknown>) {
  const timestamp = new Date().toISOString()
  const safeMessage = redactSecrets(message)
  const safeMeta = meta ? ` ${JSON.stringify(sanitizeValue(meta))}` : ''
  const line = `[${timestamp}] [${level}] ${safeMessage}${safeMeta}`
  if (level === 'ERROR') {
    console.error(line)
  } else if (level === 'WARN') {
    console.warn(line)
  } else {
    console.log(line)
  }
}

export const logger = {
  info: (message: string, meta?: Record<string, unknown>) => writeLog('INFO', message, meta),
  warn: (message: string, meta?: Record<string, unknown>) => writeLog('WARN', message, meta),
  error: (message: string, meta?: Record<string, unknown>) => writeLog('ERROR', message, meta),
}
