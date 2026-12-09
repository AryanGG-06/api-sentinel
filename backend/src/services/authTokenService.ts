import crypto from 'node:crypto'
import http from 'node:http'
import https from 'node:https'
import IORedis from 'ioredis'
import { AuthCredentialDocument, AuthCredentialModel, RefreshErrorType } from '../models/AuthCredential'
import {
  CheckErrorCategory,
  CredentialAuthStatus,
  RefreshProtocol,
  TestRefreshResult,
  TokenResponseMapping,
} from '../types/monitoring'
import { decryptSecret, encryptSecret } from '../utils/crypto'
import { SsrfError } from '../utils/errors'
import { logger, redactSecrets } from '../utils/logger'
import {
  DnsLookupFn,
  ResolvedAddress,
  createPinnedLookup,
  defaultDnsLookup,
  validateAndResolveTargetUrl,
} from '../utils/ssrf'

const MAX_TOKEN_REDIRECTS = 5
const MAX_TOKEN_RESPONSE_BYTES = 64 * 1024 // 64 KB cap for token responses
const DEFAULT_TOKEN_TIMEOUT_MS = 10_000
const DEFAULT_MAX_REFRESH_LEEWAY_MS = 30_000
const DEFAULT_LOCK_TTL_MS = 20_000
const DEFAULT_LOCK_ACQUIRE_TIMEOUT_MS = 15_000
const DEFAULT_TRANSIENT_RETRY_DELAYS_MS = [250, 750]
const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308])
const PERMANENT_OAUTH_ERRORS = new Set([
  'invalid_grant',
  'invalid_token',
  'expired_token',
  'invalid_client',
  'unauthorized_client',
  'access_denied',
  'unsupported_grant_type',
])
const TRANSIENT_OAUTH_ERRORS = new Set(['temporarily_unavailable', 'server_error', 'rate_limit_exceeded'])

export interface TokenRefreshDiagnostics {
  statusCode: number | null
  protocol: RefreshProtocol
  jsonKeys: string[]
  fields: {
    accessTokenFound: boolean
    refreshTokenFound: boolean
    expiryFound: boolean
    expirySource: 'mapped_path' | 'jwt_exp' | 'expires_in' | 'none'
    tokenTypeFound: boolean
    tokenType: string | null
  }
  accessTokenExpiresAt: string | null
}

export class ReauthorizationRequiredError extends Error {
  public readonly errorCategory: Extract<CheckErrorCategory, 'auth' | 'config'>
  public readonly diagnostics?: TokenRefreshDiagnostics

  constructor(
    message: string,
    errorCategory: Extract<CheckErrorCategory, 'auth' | 'config'> = 'auth',
    diagnostics?: TokenRefreshDiagnostics,
  ) {
    super(message)
    this.name = 'ReauthorizationRequiredError'
    this.errorCategory = errorCategory
    this.diagnostics = diagnostics
  }
}

export class TransientTokenRefreshError extends Error {
  public readonly errorCategory: CheckErrorCategory = 'auth'
  public readonly diagnostics?: TokenRefreshDiagnostics

  constructor(message: string, diagnostics?: TokenRefreshDiagnostics) {
    super(message)
    this.name = 'TransientTokenRefreshError'
    this.diagnostics = diagnostics
  }
}

export interface CredentialRecord {
  id: string
  refreshProtocol: RefreshProtocol
  responseMapping: TokenResponseMapping | null
  tokenUrl: string
  clientId: string
  encryptedClientSecret: string | null
  encryptedRefreshToken: string
  encryptedAccessToken: string | null
  tokenType: string | null
  accessTokenExpiresAt: Date | null
  accessTokenTtlMs: number | null
  refreshTokenExpiresAt: Date | null
  status: CredentialAuthStatus
  lastRefreshedAt: Date | null
  lastError: string | null
  lastErrorType: RefreshErrorType | null
  tokenVersion: number
}

export interface CredentialRepository {
  findById(credentialId: string): Promise<CredentialRecord | null>
  setStatusRefreshing(credentialId: string, expectedVersion: number): Promise<boolean>
  commitRefreshSuccess(params: {
    credentialId: string
    expectedVersion: number
    encryptedAccessToken: string
    tokenType?: string | null
    accessTokenExpiresAt: Date
    accessTokenTtlMs: number
    encryptedRefreshToken: string
    refreshTokenExpiresAt?: Date | null
    refreshedAt: Date
  }): Promise<CredentialRecord | null>
  markTransientFailure(params: {
    credentialId: string
    expectedVersion: number
    error: string
  }): Promise<void>
  markReauthorizationRequired(params: {
    credentialId: string
    expectedVersion: number
    error: string
    errorCategory: Extract<CheckErrorCategory, 'auth' | 'config'>
  }): Promise<void>
}

function toCredentialRecord(doc: AuthCredentialDocument): CredentialRecord {
  return {
    id: String(doc._id),
    refreshProtocol: doc.refreshProtocol ?? 'oauth2_form',
    responseMapping: doc.responseMapping
      ? {
          accessTokenPath: doc.responseMapping.accessTokenPath,
          refreshTokenPath: doc.responseMapping.refreshTokenPath ?? null,
          expiresInPath: doc.responseMapping.expiresInPath ?? null,
          tokenTypePath: doc.responseMapping.tokenTypePath ?? null,
        }
      : null,
    tokenUrl: doc.tokenUrl,
    clientId: doc.clientId ?? '',
    encryptedClientSecret: doc.encryptedClientSecret ?? null,
    encryptedRefreshToken: doc.encryptedRefreshToken,
    encryptedAccessToken: doc.encryptedAccessToken ?? null,
    tokenType: doc.tokenType ?? null,
    accessTokenExpiresAt: doc.accessTokenExpiresAt ?? null,
    accessTokenTtlMs: doc.accessTokenTtlMs ?? null,
    refreshTokenExpiresAt: doc.refreshTokenExpiresAt ?? null,
    status: doc.status,
    lastRefreshedAt: doc.lastRefreshedAt ?? null,
    lastError: doc.lastError ?? null,
    lastErrorType: doc.lastErrorType ?? null,
    tokenVersion: doc.tokenVersion ?? 0,
  }
}

export const mongooseCredentialRepository: CredentialRepository = {
  async findById(credentialId: string) {
    const doc = await AuthCredentialModel.findById(credentialId)
    return doc ? toCredentialRecord(doc) : null
  },

  async setStatusRefreshing(credentialId: string, expectedVersion: number) {
    const res = await AuthCredentialModel.updateOne(
      { _id: credentialId, tokenVersion: expectedVersion, status: 'ready' },
      { $set: { status: 'refreshing' } },
    )
    return res.modifiedCount > 0
  },

  async commitRefreshSuccess(params) {
    const setFields: Record<string, unknown> = {
      encryptedAccessToken: params.encryptedAccessToken,
      accessTokenExpiresAt: params.accessTokenExpiresAt,
      accessTokenTtlMs: params.accessTokenTtlMs,
      encryptedRefreshToken: params.encryptedRefreshToken,
      status: 'ready',
      lastRefreshedAt: params.refreshedAt,
      lastError: null,
      lastErrorType: null,
    }
    if (params.tokenType !== undefined) {
      setFields.tokenType = params.tokenType
    }
    if (params.refreshTokenExpiresAt !== undefined) {
      setFields.refreshTokenExpiresAt = params.refreshTokenExpiresAt
    }

    const updated = await AuthCredentialModel.findOneAndUpdate(
      { _id: params.credentialId, tokenVersion: params.expectedVersion },
      {
        $set: setFields,
        $inc: { tokenVersion: 1 },
      },
      { new: true },
    )
    return updated ? toCredentialRecord(updated) : null
  },

  async markTransientFailure(params) {
    await AuthCredentialModel.updateOne(
      { _id: params.credentialId, tokenVersion: params.expectedVersion },
      {
        $set: {
          status: 'ready',
          lastError: params.error.slice(0, 500),
          lastErrorType: 'transient',
        },
      },
    )
  },

  async markReauthorizationRequired(params) {
    await AuthCredentialModel.updateOne(
      { _id: params.credentialId, tokenVersion: params.expectedVersion },
      {
        $set: {
          status: 'reauthorization_required',
          lastError: params.error.slice(0, 500),
          lastErrorType: 'permanent',
          encryptedAccessToken: null,
          accessTokenExpiresAt: null,
          accessTokenTtlMs: null,
        },
      },
    )
  },
}

export interface DistributedLockAdapter {
  acquire(key: string, ttlMs: number): Promise<(() => Promise<void>) | null>
}

const RELEASE_LOCK_LUA = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
`

export function createRedisLockAdapter(redis: IORedis): DistributedLockAdapter {
  return {
    async acquire(key: string, ttlMs: number) {
      const lockToken = crypto.randomUUID()
      const result = await redis.set(key, lockToken, 'PX', ttlMs, 'NX')
      if (result !== 'OK') {
        return null
      }

      return async () => {
        try {
          await redis.eval(RELEASE_LOCK_LUA, 1, key, lockToken)
        } catch (err) {
          logger.warn('Failed to release Redis auth refresh lock cleanly', {
            lockKey: key,
            error: err,
          })
        }
      }
    },
  }
}

export interface TokenRefreshHttpInput {
  refreshProtocol?: RefreshProtocol
  responseMapping?: TokenResponseMapping | null
  tokenUrl: string
  refreshToken: string
  clientId?: string
  clientSecret?: string
  timeoutMs?: number
}

export interface TokenRefreshHttpResult {
  accessToken: string
  refreshToken?: string
  tokenType?: string
  expiresInSeconds?: number
  accessTokenExpiresAt?: Date
  accessTokenTtlMs?: number
  refreshTokenExpiresAt?: Date
  diagnostics?: TokenRefreshDiagnostics
}

export type TokenRefreshTransport = (
  input: TokenRefreshHttpInput,
  options?: {
    dnsLookup?: DnsLookupFn
    maxResponseBytes?: number
    maxRedirects?: number
    nowFn?: () => number
  },
) => Promise<TokenRefreshHttpResult>

interface RawHttpResponse {
  statusCode: number
  locationHeader?: string
  bodyText: string
}

function performSingleTokenPost(params: {
  url: URL
  resolvedAddresses: ResolvedAddress[]
  contentType: string
  requestBody: string
  timeoutMs: number
  maxResponseBytes: number
}): Promise<RawHttpResponse> {
  return new Promise((resolve, reject) => {
    const { url, resolvedAddresses, contentType, requestBody, timeoutMs, maxResponseBytes } = params
    const isHttps = url.protocol === 'https:'
    const transport = isHttps ? https : http
    const payload = Buffer.from(requestBody, 'utf8')

    let settled = false
    let receivedBytes = 0
    const chunks: Buffer[] = []

    const finishError = (err: Error) => {
      if (settled) return
      settled = true
      reject(err)
    }

    const req = transport.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port ? Number(url.port) : isHttps ? 443 : 80,
        path: `${url.pathname}${url.search}`,
        method: 'POST',
        headers: {
          'content-type': contentType,
          accept: 'application/json',
          'user-agent': 'API-Sentinel-Monitor/0.1',
          'content-length': String(payload.byteLength),
        },
        lookup: createPinnedLookup(resolvedAddresses),
        servername: isHttps ? url.hostname : undefined,
        timeout: timeoutMs,
      },
      (res) => {
        const contentLengthHeader = res.headers['content-length']
        if (contentLengthHeader) {
          const declaredSize = Number(contentLengthHeader)
          if (Number.isFinite(declaredSize) && declaredSize > maxResponseBytes) {
            res.destroy()
            req.destroy()
            finishError(new Error(`Token endpoint response exceeded ${maxResponseBytes} byte limit`))
            return
          }
        }

        res.on('data', (chunk: Buffer) => {
          receivedBytes += chunk.byteLength
          if (receivedBytes > maxResponseBytes) {
            res.destroy()
            req.destroy()
            finishError(new Error(`Token endpoint response exceeded ${maxResponseBytes} byte limit`))
            return
          }
          chunks.push(chunk)
        })

        res.on('end', () => {
          if (settled) return
          settled = true
          const location = Array.isArray(res.headers.location)
            ? res.headers.location[0]
            : res.headers.location
          resolve({
            statusCode: res.statusCode ?? 0,
            locationHeader: location,
            bodyText: Buffer.concat(chunks).toString('utf8'),
          })
        })

        res.on('error', (err) => {
          finishError(err)
        })
      },
    )

    req.on('timeout', () => {
      req.destroy(new Error(`Token endpoint request timed out after ${timeoutMs} ms`))
    })

    req.on('error', (err) => {
      finishError(err)
    })

    req.write(payload)
    req.end()
  })
}

function tryParseJsonObject(raw: string): Record<string, unknown> | null {
  if (!raw.trim()) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
    return null
  } catch {
    return null
  }
}

/**
 * Extracts only JSON property names (never values) for safe refresh diagnostics logging.
 */
export function extractSafeJsonPropertyNames(
  obj: Record<string, unknown> | null,
  maxDepth = 3,
  maxKeys = 30,
): string[] {
  if (!obj) return []
  const names: string[] = []

  const visit = (current: Record<string, unknown>, prefix: string, depth: number) => {
    if (depth > maxDepth || names.length >= maxKeys) return
    for (const [key, val] of Object.entries(current)) {
      if (names.length >= maxKeys) break
      const path = prefix ? `${prefix}.${key}` : key
      names.push(path)
      if (val && typeof val === 'object' && !Array.isArray(val) && depth < maxDepth) {
        visit(val as Record<string, unknown>, path, depth + 1)
      }
    }
  }

  visit(obj, '', 1)
  return names
}

const FORBIDDEN_DOT_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype'])
const VALID_DOT_SEGMENT = /^[A-Za-z0-9_-]+$/
const VALID_TOKEN_TYPE = /^[A-Za-z0-9_-]{1,32}$/

/**
 * Safely resolves a dot-separated property path on a parsed JSON object without evaluating code.
 */
export function getValueAtDotPath(root: Record<string, unknown>, dotPath: string): unknown {
  const trimmed = dotPath.trim()
  if (!trimmed) return undefined
  const segments = trimmed.split('.')
  let current: unknown = root

  for (const segment of segments) {
    if (
      !segment ||
      !VALID_DOT_SEGMENT.test(segment) ||
      FORBIDDEN_DOT_SEGMENTS.has(segment) ||
      current === null ||
      typeof current !== 'object' ||
      Array.isArray(current) ||
      !Object.prototype.hasOwnProperty.call(current, segment)
    ) {
      return undefined
    }
    current = (current as Record<string, unknown>)[segment]
  }

  return current
}

function normalizeTokenTypeValue(raw: unknown, pathLabel: string, diagnostics?: TokenRefreshDiagnostics): string {
  if (raw === undefined || raw === null) {
    return 'Bearer'
  }
  if (
    typeof raw !== 'string' ||
    containsControlChars(raw) ||
    !VALID_TOKEN_TYPE.test(raw.trim())
  ) {
    throw new ReauthorizationRequiredError(
      `Token endpoint response contains an invalid token type at "${pathLabel}"`,
      'config',
      diagnostics,
    )
  }
  const trimmed = raw.trim()
  return trimmed.toLowerCase() === 'bearer' ? 'Bearer' : trimmed
}

function containsControlChars(value: string): boolean {
  return value.includes('\r') || value.includes('\n')
}

const BASE64URL_SEGMENT_REGEX = /^[A-Za-z0-9_-]+$/

function decodeBase64UrlJsonObject(segment: string): Record<string, unknown> | null {
  if (!segment || !BASE64URL_SEGMENT_REGEX.test(segment)) {
    return null
  }
  try {
    const decoded = Buffer.from(segment, 'base64url').toString('utf8')
    return tryParseJsonObject(decoded)
  } catch {
    return null
  }
}

/**
 * Decodes an access-token JWT strictly to read `exp` and `iat` as an expiry scheduling hint.
 * Does NOT perform cryptographic signature verification or treat the token as trusted auth identity.
 */
export function parseJwtExpiryHint(
  token: string,
  nowMs: number = Date.now(),
): { accessTokenExpiresAt: Date; accessTokenTtlMs: number } {
  if (typeof token !== 'string' || !token.trim() || containsControlChars(token)) {
    throw new ReauthorizationRequiredError('Access token is not a valid JWT string', 'config')
  }

  const parts = token.split('.')
  if (parts.length !== 3) {
    throw new ReauthorizationRequiredError(
      'Access token JWT must contain header, payload, and signature segments',
      'config',
    )
  }

  const [headerSeg, payloadSeg, signatureSeg] = parts
  if (!signatureSeg || !BASE64URL_SEGMENT_REGEX.test(signatureSeg)) {
    throw new ReauthorizationRequiredError('Access token JWT signature segment is malformed', 'config')
  }

  const header = decodeBase64UrlJsonObject(headerSeg)
  const payload = decodeBase64UrlJsonObject(payloadSeg)
  if (!header || !payload) {
    throw new ReauthorizationRequiredError('Access token JWT payload could not be decoded', 'config')
  }

  const rawExp = payload.exp
  if (typeof rawExp !== 'number' || !Number.isFinite(rawExp) || rawExp <= 0) {
    throw new ReauthorizationRequiredError(
      'Access token JWT is missing a valid numeric exp claim',
      'config',
    )
  }

  const rawIat = payload.iat
  if (rawIat !== undefined && rawIat !== null) {
    if (typeof rawIat !== 'number' || !Number.isFinite(rawIat) || rawIat < 0) {
      throw new ReauthorizationRequiredError(
        'Access token JWT contains an invalid numeric iat claim',
        'config',
      )
    }
    if (rawExp <= rawIat) {
      throw new ReauthorizationRequiredError(
        'Access token JWT exp claim must be greater than iat claim',
        'config',
      )
    }
  }

  const expiresAtMs = Math.round(rawExp * 1000)
  if (expiresAtMs <= nowMs) {
    throw new ReauthorizationRequiredError(
      'Token endpoint returned an already-expired access_token JWT',
      'auth',
    )
  }

  const ttlMs =
    typeof rawIat === 'number'
      ? Math.max(1000, Math.round((rawExp - rawIat) * 1000))
      : Math.max(1000, expiresAtMs - nowMs)

  return {
    accessTokenExpiresAt: new Date(expiresAtMs),
    accessTokenTtlMs: ttlMs,
  }
}

export async function executeTokenRefreshRequest(
  input: TokenRefreshHttpInput,
  options: {
    dnsLookup?: DnsLookupFn
    maxResponseBytes?: number
    maxRedirects?: number
    nowFn?: () => number
  } = {},
): Promise<TokenRefreshHttpResult> {
  const protocol: RefreshProtocol = input.refreshProtocol ?? 'oauth2_form'
  const dnsLookup = options.dnsLookup ?? defaultDnsLookup
  const maxResponseBytes = options.maxResponseBytes ?? MAX_TOKEN_RESPONSE_BYTES
  const maxRedirects = options.maxRedirects ?? MAX_TOKEN_REDIRECTS
  const nowFn = options.nowFn ?? (() => Date.now())
  const timeoutMs = Math.min(15_000, Math.max(1_000, input.timeoutMs ?? DEFAULT_TOKEN_TIMEOUT_MS))
  const deadlineMs = Date.now() + timeoutMs

  let contentType: string
  let requestBody: string
  if (protocol === 'custom_json') {
    contentType = 'application/json'
    requestBody = JSON.stringify({ refresh_token: input.refreshToken })
  } else {
    contentType = 'application/x-www-form-urlencoded'
    const formParams = new URLSearchParams()
    formParams.set('grant_type', 'refresh_token')
    formParams.set('refresh_token', input.refreshToken)
    if (input.clientId && input.clientId.trim().length > 0) {
      formParams.set('client_id', input.clientId.trim())
    }
    if (input.clientSecret && input.clientSecret.length > 0) {
      formParams.set('client_secret', input.clientSecret)
    }
    requestBody = formParams.toString()
  }

  const knownSecrets = [input.refreshToken, input.clientSecret]
  let currentUrlStr = input.tokenUrl
  let initialOrigin: string | null = null
  let response: RawHttpResponse | null = null

  try {
    for (let redirectCount = 0; redirectCount <= maxRedirects; redirectCount += 1) {
      const remainingMs = deadlineMs - Date.now()
      if (remainingMs <= 0) {
        throw new TransientTokenRefreshError(`Token endpoint request timed out after ${timeoutMs} ms`)
      }

      const { url, resolvedAddresses } = await validateAndResolveTargetUrl(currentUrlStr, dnsLookup)
      if (initialOrigin === null) {
        initialOrigin = url.origin
      } else if (url.origin !== initialOrigin) {
        throw new SsrfError('Cross-origin redirects are not allowed for token endpoints')
      }

      const hopResponse = await performSingleTokenPost({
        url,
        resolvedAddresses,
        contentType,
        requestBody,
        timeoutMs: remainingMs,
        maxResponseBytes,
      })

      if (REDIRECT_STATUS_CODES.has(hopResponse.statusCode) && hopResponse.locationHeader) {
        if (redirectCount >= maxRedirects) {
          throw new ReauthorizationRequiredError(
            `Token endpoint exceeded maximum redirect limit (${maxRedirects})`,
            'config',
          )
        }
        const nextUrl = new URL(hopResponse.locationHeader, url)
        // Always validate the redirect target against SSRF before rejecting/following
        await validateAndResolveTargetUrl(nextUrl.toString(), dnsLookup)
        if (nextUrl.origin !== initialOrigin) {
          throw new SsrfError('Cross-origin redirects are not allowed for token endpoints')
        }
        if (hopResponse.statusCode !== 307 && hopResponse.statusCode !== 308) {
          throw new ReauthorizationRequiredError(
            `Token endpoint returned unsupported redirect HTTP ${hopResponse.statusCode} for POST request`,
            'config',
          )
        }
        currentUrlStr = nextUrl.toString()
        continue
      }

      response = hopResponse
      break
    }
  } catch (err) {
    if (err instanceof ReauthorizationRequiredError || err instanceof TransientTokenRefreshError) {
      throw err
    }
    if (err instanceof SsrfError) {
      throw new ReauthorizationRequiredError(
        `SSRF protection blocked token endpoint: ${redactSecrets(err.message, knownSecrets)}`,
        'config',
      )
    }
    const safeMsg = redactSecrets(err instanceof Error ? err.message : 'Token request failed', knownSecrets)
    throw new TransientTokenRefreshError(safeMsg)
  }

  if (!response) {
    throw new ReauthorizationRequiredError(
      `Token endpoint exceeded maximum redirect limit (${maxRedirects})`,
      'config',
    )
  }

  const parsedBody = tryParseJsonObject(response.bodyText)
  const jsonKeys = extractSafeJsonPropertyNames(parsedBody)
  const baseDiagnostics: TokenRefreshDiagnostics = {
    statusCode: response.statusCode,
    protocol,
    jsonKeys,
    fields: {
      accessTokenFound: false,
      refreshTokenFound: false,
      expiryFound: false,
      expirySource: 'none',
      tokenTypeFound: false,
      tokenType: null,
    },
    accessTokenExpiresAt: null,
  }
  const safeDiagMeta = {
    protocol,
    method: 'POST',
    statusCode: response.statusCode,
    jsonKeys,
  }
  if (response.statusCode >= 200 && response.statusCode < 300) {
    logger.info('Token refresh response received', safeDiagMeta)
  } else {
    logger.warn('Token refresh error response received', safeDiagMeta)
  }

  const rawOAuthError =
    parsedBody && typeof parsedBody.error === 'string' ? parsedBody.error.trim().toLowerCase() : null
  const rawOAuthDesc =
    parsedBody && typeof parsedBody.error_description === 'string'
      ? redactSecrets(parsedBody.error_description.trim(), knownSecrets)
      : null
  const rawCustomMessage =
    parsedBody && typeof parsedBody.message === 'string'
      ? redactSecrets(parsedBody.message.trim(), knownSecrets)
      : null

  // Transient HTTP failures (rate limit, timeout, server errors)
  if (response.statusCode === 408 || response.statusCode === 429 || response.statusCode >= 500) {
    const detail = rawOAuthError ? ` (${rawOAuthError})` : ''
    throw new TransientTokenRefreshError(
      `Token endpoint temporarily unavailable (HTTP ${response.statusCode}${detail})`,
      baseDiagnostics,
    )
  }

  // Permanent auth/credential rejections
  if (response.statusCode === 400 || response.statusCode === 401 || response.statusCode === 403) {
    if (rawOAuthError && TRANSIENT_OAUTH_ERRORS.has(rawOAuthError)) {
      throw new TransientTokenRefreshError(
        `Token endpoint temporarily unavailable (${rawOAuthError})`,
        baseDiagnostics,
      )
    }
    const detail = rawOAuthError
      ? `${rawOAuthError}${rawOAuthDesc ? `: ${rawOAuthDesc}` : ''}`
      : rawCustomMessage || `HTTP ${response.statusCode}`
    throw new ReauthorizationRequiredError(
      `Token refresh rejected (${redactSecrets(detail, knownSecrets)})`,
      'auth',
      baseDiagnostics,
    )
  }

  // Method mismatch / endpoint configuration error (e.g. wrong URL or method not allowed)
  if (response.statusCode === 405) {
    throw new ReauthorizationRequiredError(
      'Token endpoint rejected POST request with HTTP 405 (Method Not Allowed); verify the Token URL accepts POST',
      'config',
      baseDiagnostics,
    )
  }

  // Other 4xx or non-2xx responses are configuration/protocol errors
  if (response.statusCode < 200 || response.statusCode >= 300) {
    throw new ReauthorizationRequiredError(
      `Token endpoint returned unexpected HTTP ${response.statusCode}`,
      'config',
      baseDiagnostics,
    )
  }

  if (!parsedBody) {
    throw new ReauthorizationRequiredError(
      'Token endpoint did not return a valid JSON object',
      'config',
      baseDiagnostics,
    )
  }

  const mapping = input.responseMapping ?? null
  if (mapping) {
    if (typeof parsedBody.success === 'boolean' && parsedBody.success !== true) {
      const detail = rawCustomMessage || rawOAuthError || 'success=false'
      throw new ReauthorizationRequiredError(
        `Token refresh rejected (${redactSecrets(detail, knownSecrets)})`,
        'auth',
        baseDiagnostics,
      )
    }

    const rawAccessToken = getValueAtDotPath(parsedBody, mapping.accessTokenPath)
    const rawRefreshToken = mapping.refreshTokenPath
      ? getValueAtDotPath(parsedBody, mapping.refreshTokenPath)
      : undefined
    const rawExpiry = mapping.expiresInPath
      ? getValueAtDotPath(parsedBody, mapping.expiresInPath)
      : undefined
    const rawTokenType = mapping.tokenTypePath
      ? getValueAtDotPath(parsedBody, mapping.tokenTypePath)
      : undefined

    const accessValid =
      typeof rawAccessToken === 'string' &&
      rawAccessToken.trim().length > 0 &&
      !containsControlChars(rawAccessToken)
    const refreshPresent = rawRefreshToken !== undefined && rawRefreshToken !== null
    const refreshValid =
      refreshPresent &&
      typeof rawRefreshToken === 'string' &&
      rawRefreshToken.trim().length > 0 &&
      !containsControlChars(rawRefreshToken)

    baseDiagnostics.fields.accessTokenFound = accessValid
    baseDiagnostics.fields.refreshTokenFound = refreshValid

    if (!accessValid) {
      throw new ReauthorizationRequiredError(
        `Token response is missing a valid access token at "${mapping.accessTokenPath}"`,
        'config',
        baseDiagnostics,
      )
    }

    if (refreshPresent && !refreshValid) {
      throw new ReauthorizationRequiredError(
        `Token response contains an invalid refresh token at "${mapping.refreshTokenPath}"`,
        'config',
        baseDiagnostics,
      )
    }

    const normalizedTokenType = mapping.tokenTypePath
      ? normalizeTokenTypeValue(rawTokenType, mapping.tokenTypePath, baseDiagnostics)
      : 'Bearer'
    baseDiagnostics.fields.tokenTypeFound = rawTokenType !== undefined && rawTokenType !== null
    baseDiagnostics.fields.tokenType = normalizedTokenType

    const currentNowMs = nowFn()
    let accessTokenExpiresAt: Date | undefined
    let accessTokenTtlMs: number | undefined
    let expiresInSeconds: number | undefined

    if (mapping.expiresInPath && rawExpiry !== undefined && rawExpiry !== null) {
      if (typeof rawExpiry !== 'number' || !Number.isFinite(rawExpiry) || rawExpiry <= 0) {
        throw new ReauthorizationRequiredError(
          `Token response contains an invalid positive numeric expiry at "${mapping.expiresInPath}"`,
          'config',
          baseDiagnostics,
        )
      }
      expiresInSeconds = rawExpiry
      accessTokenTtlMs = Math.round(rawExpiry * 1000)
      accessTokenExpiresAt = new Date(currentNowMs + accessTokenTtlMs)
      baseDiagnostics.fields.expiryFound = true
      baseDiagnostics.fields.expirySource = 'mapped_path'
      baseDiagnostics.accessTokenExpiresAt = accessTokenExpiresAt.toISOString()
    } else {
      try {
        const jwtHint = parseJwtExpiryHint(rawAccessToken, currentNowMs)
        accessTokenExpiresAt = jwtHint.accessTokenExpiresAt
        accessTokenTtlMs = jwtHint.accessTokenTtlMs
        baseDiagnostics.fields.expiryFound = true
        baseDiagnostics.fields.expirySource = 'jwt_exp'
        baseDiagnostics.accessTokenExpiresAt = accessTokenExpiresAt.toISOString()
      } catch (jwtErr) {
        if (jwtErr instanceof ReauthorizationRequiredError && jwtErr.errorCategory === 'auth') {
          throw new ReauthorizationRequiredError(jwtErr.message, 'auth', baseDiagnostics)
        }
        const reason = mapping.expiresInPath
          ? `Unable to determine access token expiry: "${mapping.expiresInPath}" was absent and access token is not a JWT with a valid exp claim`
          : 'Unable to determine access token expiry: configure an expiry path or return a JWT access token with a valid exp claim'
        throw new ReauthorizationRequiredError(reason, 'config', baseDiagnostics)
      }
    }

    return {
      accessToken: rawAccessToken,
      ...(refreshValid ? { refreshToken: rawRefreshToken as string } : {}),
      tokenType: normalizedTokenType,
      ...(expiresInSeconds !== undefined ? { expiresInSeconds } : {}),
      accessTokenExpiresAt,
      accessTokenTtlMs,
      diagnostics: baseDiagnostics,
    }
  }

  if (protocol === 'custom_json') {
    if (typeof parsedBody.success !== 'boolean') {
      throw new ReauthorizationRequiredError(
        'Custom token endpoint response is missing boolean success field',
        'config',
        baseDiagnostics,
      )
    }

    if (parsedBody.success !== true) {
      const detail = rawCustomMessage || rawOAuthError || 'success=false'
      throw new ReauthorizationRequiredError(
        `Token refresh rejected (${redactSecrets(detail, knownSecrets)})`,
        'auth',
        baseDiagnostics,
      )
    }

    const dataObj =
      parsedBody.data && typeof parsedBody.data === 'object' && !Array.isArray(parsedBody.data)
        ? (parsedBody.data as Record<string, unknown>)
        : null
    const tokensObj =
      dataObj?.tokens && typeof dataObj.tokens === 'object' && !Array.isArray(dataObj.tokens)
        ? (dataObj.tokens as Record<string, unknown>)
        : null

    if (!tokensObj) {
      throw new ReauthorizationRequiredError(
        'Custom token endpoint response is missing data.tokens object',
        'config',
        baseDiagnostics,
      )
    }

    const accessToken = tokensObj.access_token
    if (
      typeof accessToken !== 'string' ||
      accessToken.trim().length === 0 ||
      containsControlChars(accessToken)
    ) {
      throw new ReauthorizationRequiredError(
        'Custom token endpoint response is missing a valid data.tokens.access_token',
        'config',
        baseDiagnostics,
      )
    }
    baseDiagnostics.fields.accessTokenFound = true

    let expiryHint: { accessTokenExpiresAt: Date; accessTokenTtlMs: number }
    try {
      expiryHint = parseJwtExpiryHint(accessToken, nowFn())
    } catch (jwtErr) {
      if (jwtErr instanceof ReauthorizationRequiredError) {
        throw new ReauthorizationRequiredError(jwtErr.message, jwtErr.errorCategory, baseDiagnostics)
      }
      throw jwtErr
    }
    baseDiagnostics.fields.expiryFound = true
    baseDiagnostics.fields.expirySource = 'jwt_exp'
    baseDiagnostics.accessTokenExpiresAt = expiryHint.accessTokenExpiresAt.toISOString()

    const rawRefreshToken = tokensObj.refresh_token
    let rotatedRefreshToken: string | undefined
    if (rawRefreshToken !== undefined && rawRefreshToken !== null) {
      if (
        typeof rawRefreshToken !== 'string' ||
        rawRefreshToken.trim().length === 0 ||
        containsControlChars(rawRefreshToken)
      ) {
        throw new ReauthorizationRequiredError(
          'Custom token endpoint response contains an invalid data.tokens.refresh_token',
          'config',
          baseDiagnostics,
        )
      }
      rotatedRefreshToken = rawRefreshToken
      baseDiagnostics.fields.refreshTokenFound = true
    }

    return {
      accessToken,
      ...(rotatedRefreshToken !== undefined ? { refreshToken: rotatedRefreshToken } : {}),
      tokenType: 'Bearer',
      accessTokenExpiresAt: expiryHint.accessTokenExpiresAt,
      accessTokenTtlMs: expiryHint.accessTokenTtlMs,
      diagnostics: baseDiagnostics,
    }
  }

  if (rawOAuthError && !parsedBody.access_token) {
    if (TRANSIENT_OAUTH_ERRORS.has(rawOAuthError)) {
      throw new TransientTokenRefreshError(
        `Token endpoint temporarily unavailable (${rawOAuthError})`,
        baseDiagnostics,
      )
    }
    if (PERMANENT_OAUTH_ERRORS.has(rawOAuthError)) {
      throw new ReauthorizationRequiredError(
        `Token refresh rejected (${rawOAuthError})`,
        'auth',
        baseDiagnostics,
      )
    }
    throw new ReauthorizationRequiredError(
      `Token endpoint returned error (${redactSecrets(rawOAuthError, knownSecrets)})`,
      'auth',
      baseDiagnostics,
    )
  }

  const accessToken = parsedBody.access_token
  const refreshToken = parsedBody.refresh_token
  const expiresIn = parsedBody.expires_in
  const refreshTokenExpiresAtRaw = parsedBody.refresh_token_expires_at

  if (typeof accessToken !== 'string' || accessToken.trim().length === 0 || containsControlChars(accessToken)) {
    throw new ReauthorizationRequiredError(
      'Token endpoint response is missing a valid access_token',
      'config',
      baseDiagnostics,
    )
  }
  baseDiagnostics.fields.accessTokenFound = true

  if (typeof refreshToken !== 'string' || refreshToken.trim().length === 0 || containsControlChars(refreshToken)) {
    throw new ReauthorizationRequiredError(
      'Token endpoint response is missing a valid rotated refresh_token',
      'config',
      baseDiagnostics,
    )
  }
  baseDiagnostics.fields.refreshTokenFound = true

  if (typeof expiresIn !== 'number' || !Number.isFinite(expiresIn) || expiresIn <= 0) {
    throw new ReauthorizationRequiredError(
      'Token endpoint response is missing a valid positive expires_in (seconds)',
      'config',
      baseDiagnostics,
    )
  }
  const oauthNowMs = nowFn()
  baseDiagnostics.fields.expiryFound = true
  baseDiagnostics.fields.expirySource = 'expires_in'
  baseDiagnostics.accessTokenExpiresAt = new Date(oauthNowMs + Math.round(expiresIn * 1000)).toISOString()

  let refreshTokenExpiresAt: Date | undefined
  if (refreshTokenExpiresAtRaw !== undefined && refreshTokenExpiresAtRaw !== null) {
    if (typeof refreshTokenExpiresAtRaw !== 'string' || Number.isNaN(Date.parse(refreshTokenExpiresAtRaw))) {
      throw new ReauthorizationRequiredError(
        'Token endpoint returned an invalid refresh_token_expires_at timestamp',
        'config',
        baseDiagnostics,
      )
    }
    refreshTokenExpiresAt = new Date(refreshTokenExpiresAtRaw)
  }

  const oauthTokenType =
    parsedBody.token_type !== undefined && parsedBody.token_type !== null
      ? normalizeTokenTypeValue(parsedBody.token_type, 'token_type', baseDiagnostics)
      : 'Bearer'
  baseDiagnostics.fields.tokenTypeFound =
    parsedBody.token_type !== undefined && parsedBody.token_type !== null
  baseDiagnostics.fields.tokenType = oauthTokenType

  return {
    accessToken,
    refreshToken,
    tokenType: oauthTokenType,
    expiresInSeconds: expiresIn,
    refreshTokenExpiresAt,
    diagnostics: baseDiagnostics,
  }
}

export interface AuthTokenServiceOptions {
  repo?: CredentialRepository
  lockAdapter?: DistributedLockAdapter
  transport?: TokenRefreshTransport
  dnsLookup?: DnsLookupFn
  nowFn?: () => number
  sleepFn?: (ms: number) => Promise<void>
  refreshBufferMs?: number
  lockTtlMs?: number
  lockAcquireTimeoutMs?: number
  transientRetryDelaysMs?: number[]
}

export interface AcquiredAccessToken {
  accessToken: string
  tokenType?: string
  usedCachedToken: boolean
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export class AuthTokenService {
  private readonly repo: CredentialRepository
  private readonly lockAdapter?: DistributedLockAdapter
  private readonly transport: TokenRefreshTransport
  private readonly dnsLookup: DnsLookupFn
  private readonly nowFn: () => number
  private readonly sleepFn: (ms: number) => Promise<void>
  private readonly refreshBufferMs?: number
  private readonly lockTtlMs: number
  private readonly lockAcquireTimeoutMs: number
  private readonly transientRetryDelaysMs: number[]
  private readonly localMutexChains = new Map<string, Promise<void>>()

  constructor(
    private readonly encryptionKey: Buffer,
    options: AuthTokenServiceOptions = {},
  ) {
    this.repo = options.repo ?? mongooseCredentialRepository
    this.lockAdapter = options.lockAdapter
    this.transport = options.transport ?? executeTokenRefreshRequest
    this.dnsLookup = options.dnsLookup ?? defaultDnsLookup
    this.nowFn = options.nowFn ?? (() => Date.now())
    this.sleepFn = options.sleepFn ?? defaultSleep
    this.refreshBufferMs = options.refreshBufferMs
    this.lockTtlMs = options.lockTtlMs ?? DEFAULT_LOCK_TTL_MS
    this.lockAcquireTimeoutMs = options.lockAcquireTimeoutMs ?? DEFAULT_LOCK_ACQUIRE_TIMEOUT_MS
    this.transientRetryDelaysMs = options.transientRetryDelaysMs ?? DEFAULT_TRANSIENT_RETRY_DELAYS_MS
  }

  private isRefreshTokenExpired(cred: CredentialRecord, nowMs: number): boolean {
    return Boolean(cred.refreshTokenExpiresAt && cred.refreshTokenExpiresAt.getTime() <= nowMs)
  }

  private getEffectiveLeewayMs(cred: CredentialRecord): number {
    if (this.refreshBufferMs !== undefined) {
      return this.refreshBufferMs
    }
    if (cred.accessTokenTtlMs && cred.accessTokenTtlMs > 0) {
      return Math.min(DEFAULT_MAX_REFRESH_LEEWAY_MS, Math.floor(cred.accessTokenTtlMs * 0.2))
    }
    return DEFAULT_MAX_REFRESH_LEEWAY_MS
  }

  private isAccessTokenUsable(cred: CredentialRecord, nowMs: number): boolean {
    if (!cred.encryptedAccessToken || !cred.accessTokenExpiresAt) {
      return false
    }
    const leewayMs = this.getEffectiveLeewayMs(cred)
    return nowMs < cred.accessTokenExpiresAt.getTime() - leewayMs
  }

  private decryptUsableAccessToken(cred: CredentialRecord): string {
    if (!cred.encryptedAccessToken) {
      throw new Error('Missing encrypted access token')
    }
    const token = decryptSecret(cred.encryptedAccessToken, this.encryptionKey)
    if (!token || containsControlChars(token)) {
      throw new ReauthorizationRequiredError('Stored access token is invalid', 'config')
    }
    return token
  }

  private async runWithCredentialLock<T>(credentialId: string, fn: () => Promise<T>): Promise<T> {
    // 1) Serialize within the current process first
    const previous = this.localMutexChains.get(credentialId) ?? Promise.resolve()
    let releaseLocal!: () => void
    const current = new Promise<void>((resolve) => {
      releaseLocal = resolve
    })
    const chained = previous.catch(() => undefined).then(() => current)
    this.localMutexChains.set(credentialId, chained)

    await previous.catch(() => undefined)

    let releaseDistributed: (() => Promise<void>) | null = null
    try {
      // 2) Acquire cross-process Redis lock when configured
      if (this.lockAdapter) {
        const lockKey = `api-sentinel:auth-refresh-lock:${credentialId}`
        const deadline = Date.now() + this.lockAcquireTimeoutMs

        while (true) {
          releaseDistributed = await this.lockAdapter.acquire(lockKey, this.lockTtlMs)
          if (releaseDistributed) break
          if (Date.now() >= deadline) {
            throw new TransientTokenRefreshError('Timed out waiting for concurrent token refresh')
          }
          await this.sleepFn(50 + Math.floor(Math.random() * 50))
        }
      }

      return await fn()
    } finally {
      if (releaseDistributed) {
        await releaseDistributed()
      }
      releaseLocal()
      if (this.localMutexChains.get(credentialId) === chained) {
        this.localMutexChains.delete(credentialId)
      }
    }
  }

  async getAccessTokenForCredential(
    credentialId: string,
    options: { forceRefresh?: boolean; timeoutMs?: number } = {},
  ): Promise<AcquiredAccessToken> {
    const initial = await this.repo.findById(credentialId)
    if (!initial) {
      throw new ReauthorizationRequiredError('Authentication credential record not found', 'config')
    }

    const nowMs = this.nowFn()
    if (initial.status === 'reauthorization_required') {
      throw new ReauthorizationRequiredError(
        initial.lastError || 'Reauthorization required: replace the refresh token to resume checks',
        initial.lastErrorType === 'permanent' ? 'auth' : 'config',
      )
    }

    if (this.isRefreshTokenExpired(initial, nowMs)) {
      const msg = 'Refresh token has expired; manual reauthorization is required'
      await this.repo.markReauthorizationRequired({
        credentialId: initial.id,
        expectedVersion: initial.tokenVersion,
        error: msg,
        errorCategory: 'auth',
      })
      throw new ReauthorizationRequiredError(msg, 'auth')
    }

    if (!options.forceRefresh && this.isAccessTokenUsable(initial, nowMs)) {
      return {
        accessToken: this.decryptUsableAccessToken(initial),
        ...(initial.tokenType && initial.tokenType !== 'Bearer'
          ? { tokenType: initial.tokenType }
          : {}),
        usedCachedToken: true,
      }
    }

    return this.runWithCredentialLock(credentialId, async () => {
      const latest = await this.repo.findById(credentialId)
      if (!latest) {
        throw new ReauthorizationRequiredError('Authentication credential record not found', 'config')
      }

      const lockedNowMs = this.nowFn()
      if (latest.status === 'reauthorization_required') {
        throw new ReauthorizationRequiredError(
          latest.lastError || 'Reauthorization required: replace the refresh token to resume checks',
          'auth',
        )
      }

      if (this.isRefreshTokenExpired(latest, lockedNowMs)) {
        const msg = 'Refresh token has expired; manual reauthorization is required'
        await this.repo.markReauthorizationRequired({
          credentialId: latest.id,
          expectedVersion: latest.tokenVersion,
          error: msg,
          errorCategory: 'auth',
        })
        throw new ReauthorizationRequiredError(msg, 'auth')
      }

      // Double-checked locking: another worker may have refreshed while we waited
      if (this.isAccessTokenUsable(latest, lockedNowMs) && (!options.forceRefresh || latest.tokenVersion > initial.tokenVersion)) {
        return {
          accessToken: this.decryptUsableAccessToken(latest),
          ...(latest.tokenType && latest.tokenType !== 'Bearer'
            ? { tokenType: latest.tokenType }
            : {}),
          usedCachedToken: true,
        }
      }

      await this.repo.setStatusRefreshing(latest.id, latest.tokenVersion)

      const currentRefreshToken = decryptSecret(latest.encryptedRefreshToken, this.encryptionKey)
      const currentClientSecret = latest.encryptedClientSecret
        ? decryptSecret(latest.encryptedClientSecret, this.encryptionKey)
        : undefined
      const knownSecrets = [currentRefreshToken, currentClientSecret]

      let refreshed: TokenRefreshHttpResult | null = null
      let lastTransientErr: TransientTokenRefreshError | null = null

      const maxAttempts = 1 + this.transientRetryDelaysMs.length
      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        try {
          refreshed = await this.transport(
            {
              refreshProtocol: latest.refreshProtocol ?? 'oauth2_form',
              responseMapping: latest.responseMapping ?? null,
              tokenUrl: latest.tokenUrl,
              refreshToken: currentRefreshToken,
              clientId: latest.clientId || undefined,
              clientSecret: currentClientSecret,
              timeoutMs: options.timeoutMs,
            },
            { dnsLookup: this.dnsLookup, nowFn: this.nowFn },
          )
          lastTransientErr = null
          break
        } catch (err) {
          if (err instanceof ReauthorizationRequiredError) {
            const safeMsg = redactSecrets(err.message, knownSecrets)
            await this.repo.markReauthorizationRequired({
              credentialId: latest.id,
              expectedVersion: latest.tokenVersion,
              error: safeMsg,
              errorCategory: err.errorCategory,
            })
            throw new ReauthorizationRequiredError(safeMsg, err.errorCategory)
          }

          if (err instanceof TransientTokenRefreshError) {
            lastTransientErr = err
            if (attempt < this.transientRetryDelaysMs.length) {
              await this.sleepFn(this.transientRetryDelaysMs[attempt])
              continue
            }
            break
          }

          const safeMsg = redactSecrets(
            err instanceof Error ? err.message : 'Unexpected token refresh error',
            knownSecrets,
          )
          lastTransientErr = new TransientTokenRefreshError(safeMsg)
          if (attempt < this.transientRetryDelaysMs.length) {
            await this.sleepFn(this.transientRetryDelaysMs[attempt])
            continue
          }
        }
      }

      if (!refreshed) {
        const safeMsg = redactSecrets(
          lastTransientErr?.message || 'Token refresh failed due to transient error',
          knownSecrets,
        )
        await this.repo.markTransientFailure({
          credentialId: latest.id,
          expectedVersion: latest.tokenVersion,
          error: safeMsg,
        })
        throw new TransientTokenRefreshError(safeMsg)
      }

      const issuedAtMs = this.nowFn()
      let ttlMs: number
      let accessTokenExpiresAt: Date
      if (refreshed.accessTokenExpiresAt) {
        accessTokenExpiresAt = refreshed.accessTokenExpiresAt
        ttlMs =
          refreshed.accessTokenTtlMs ??
          Math.max(1000, accessTokenExpiresAt.getTime() - issuedAtMs)
      } else if (typeof refreshed.expiresInSeconds === 'number') {
        ttlMs = Math.round(refreshed.expiresInSeconds * 1000)
        accessTokenExpiresAt = new Date(issuedAtMs + ttlMs)
      } else {
        throw new ReauthorizationRequiredError(
          'Token refresh response did not provide access token expiry',
          'config',
        )
      }

      const encryptedAccessToken = encryptSecret(refreshed.accessToken, this.encryptionKey)
      const encryptedRefreshToken =
        refreshed.refreshToken !== undefined
          ? encryptSecret(refreshed.refreshToken, this.encryptionKey)
          : latest.encryptedRefreshToken

      const committed = await this.repo.commitRefreshSuccess({
        credentialId: latest.id,
        expectedVersion: latest.tokenVersion,
        encryptedAccessToken,
        tokenType: refreshed.tokenType ?? 'Bearer',
        accessTokenExpiresAt,
        accessTokenTtlMs: ttlMs,
        encryptedRefreshToken,
        ...(refreshed.refreshTokenExpiresAt !== undefined
          ? { refreshTokenExpiresAt: refreshed.refreshTokenExpiresAt }
          : {}),
        refreshedAt: new Date(issuedAtMs),
      })

      if (!committed) {
        // Another writer updated tokenVersion concurrently; reload the newer credential instead of overwriting
        const concurrent = await this.repo.findById(credentialId)
        if (concurrent && concurrent.status === 'ready' && this.isAccessTokenUsable(concurrent, this.nowFn())) {
          return {
            accessToken: this.decryptUsableAccessToken(concurrent),
            ...(concurrent.tokenType && concurrent.tokenType !== 'Bearer'
              ? { tokenType: concurrent.tokenType }
              : {}),
            usedCachedToken: true,
          }
        }
        throw new TransientTokenRefreshError('Concurrent credential update occurred; retrying on next check')
      }

      // Guard: if the provider itself returned a refresh_token_expires_at already in the past
      if (committed.refreshTokenExpiresAt && committed.refreshTokenExpiresAt.getTime() <= issuedAtMs) {
        const msg = 'Refresh token has expired; manual reauthorization is required'
        await this.repo.markReauthorizationRequired({
          credentialId: committed.id,
          expectedVersion: committed.tokenVersion,
          error: msg,
          errorCategory: 'auth',
        })
        throw new ReauthorizationRequiredError(msg, 'auth')
      }

      return {
        accessToken: refreshed.accessToken,
        ...(refreshed.tokenType && refreshed.tokenType !== 'Bearer'
          ? { tokenType: refreshed.tokenType }
          : {}),
        usedCachedToken: false,
      }
    })
  }

  /**
   * Executes a safe on-demand refresh probe without returning or logging any token values.
   * When testing an existing saved credential, acquires its lock and persists any rotated tokens.
   */
  async testRefreshConfiguration(params: {
    credentialId?: string | null
    refreshProtocol: RefreshProtocol
    responseMapping?: TokenResponseMapping | null
    tokenUrl: string
    refreshToken?: string
    clientId?: string
    clientSecret?: string
    timeoutMs?: number
  }): Promise<TestRefreshResult> {
    const checkedAt = new Date(this.nowFn()).toISOString()

    const runProbe = async (
      resolvedRefreshToken: string,
      resolvedClientSecret?: string,
    ): Promise<{ result: TestRefreshResult; refreshed?: TokenRefreshHttpResult }> => {
      const knownSecrets = [resolvedRefreshToken, resolvedClientSecret]
      try {
        const refreshed = await this.transport(
          {
            refreshProtocol: params.refreshProtocol,
            responseMapping: params.responseMapping ?? null,
            tokenUrl: params.tokenUrl,
            refreshToken: resolvedRefreshToken,
            clientId: params.clientId || undefined,
            clientSecret: resolvedClientSecret,
            timeoutMs: params.timeoutMs,
          },
          { dnsLookup: this.dnsLookup, nowFn: this.nowFn },
        )

        const diag = refreshed.diagnostics
        const expiryIso =
          diag?.accessTokenExpiresAt ??
          (refreshed.accessTokenExpiresAt
            ? refreshed.accessTokenExpiresAt.toISOString()
            : typeof refreshed.expiresInSeconds === 'number'
              ? new Date(this.nowFn() + Math.round(refreshed.expiresInSeconds * 1000)).toISOString()
              : null)

        return {
          refreshed,
          result: {
            ok: true,
            checkedAt,
            statusCode: diag?.statusCode ?? 200,
            protocol: params.refreshProtocol,
            jsonKeys: diag?.jsonKeys ?? [],
            fields: diag?.fields ?? {
              accessTokenFound: true,
              refreshTokenFound: refreshed.refreshToken !== undefined,
              expiryFound: Boolean(expiryIso),
              expirySource: refreshed.accessTokenExpiresAt ? 'jwt_exp' : 'expires_in',
              tokenTypeFound: Boolean(refreshed.tokenType),
              tokenType: refreshed.tokenType ?? 'Bearer',
            },
            accessTokenExpiresAt: expiryIso,
            error: null,
            errorCategory: null,
          },
        }
      } catch (err) {
        const diag =
          err instanceof ReauthorizationRequiredError || err instanceof TransientTokenRefreshError
            ? err.diagnostics
            : undefined
        const errorCategory: CheckErrorCategory =
          err instanceof ReauthorizationRequiredError ? err.errorCategory : 'auth'
        const message = redactSecrets(
          err instanceof Error ? err.message : 'Token refresh failed',
          knownSecrets,
        ).slice(0, 500)

        return {
          result: {
            ok: false,
            checkedAt,
            statusCode: diag?.statusCode ?? null,
            protocol: params.refreshProtocol,
            jsonKeys: diag?.jsonKeys ?? [],
            fields: diag?.fields ?? {
              accessTokenFound: false,
              refreshTokenFound: false,
              expiryFound: false,
              expirySource: 'none',
              tokenTypeFound: false,
              tokenType: null,
            },
            accessTokenExpiresAt: diag?.accessTokenExpiresAt ?? null,
            error: message,
            errorCategory,
          },
        }
      }
    }

    if (params.credentialId) {
      return this.runWithCredentialLock(params.credentialId, async () => {
        const latest = await this.repo.findById(params.credentialId!)
        if (!latest) {
          throw new ReauthorizationRequiredError('Authentication credential record not found', 'config')
        }
        const activeRefreshToken =
          params.refreshToken && params.refreshToken.trim().length > 0
            ? params.refreshToken
            : decryptSecret(latest.encryptedRefreshToken, this.encryptionKey)
        const activeClientSecret =
          params.clientSecret && params.clientSecret.length > 0
            ? params.clientSecret
            : latest.encryptedClientSecret
              ? decryptSecret(latest.encryptedClientSecret, this.encryptionKey)
              : undefined

        const { result, refreshed } = await runProbe(activeRefreshToken, activeClientSecret)

        // If testing against the saved credential and refresh succeeded, persist rotated tokens safely
        if (refreshed) {
          const issuedAtMs = this.nowFn()
          const accessTokenExpiresAt =
            refreshed.accessTokenExpiresAt ??
            new Date(issuedAtMs + Math.round((refreshed.expiresInSeconds ?? 0) * 1000))
          const ttlMs =
            refreshed.accessTokenTtlMs ??
            Math.max(1000, accessTokenExpiresAt.getTime() - issuedAtMs)
          await this.repo.commitRefreshSuccess({
            credentialId: latest.id,
            expectedVersion: latest.tokenVersion,
            encryptedAccessToken: encryptSecret(refreshed.accessToken, this.encryptionKey),
            tokenType: refreshed.tokenType ?? 'Bearer',
            accessTokenExpiresAt,
            accessTokenTtlMs: ttlMs,
            encryptedRefreshToken:
              refreshed.refreshToken !== undefined
                ? encryptSecret(refreshed.refreshToken, this.encryptionKey)
                : latest.encryptedRefreshToken,
            ...(refreshed.refreshTokenExpiresAt !== undefined
              ? { refreshTokenExpiresAt: refreshed.refreshTokenExpiresAt }
              : {}),
            refreshedAt: new Date(issuedAtMs),
          })
        }

        return result
      })
    }

    const { result } = await runProbe(params.refreshToken ?? '', params.clientSecret)
    return result
  }
}
