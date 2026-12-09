import http from 'node:http'
import https from 'node:https'
import {
  CheckErrorCategory,
  CheckExecutionResult,
  HttpMethod,
  RequestBodyFormat,
  ResolvedRequestBody,
} from '../types/monitoring'
import { SsrfError, ValidationError } from '../utils/errors'
import { redactSecrets } from '../utils/logger'
import { resolveRequestPayload } from '../utils/requestBody'
import {
  MAX_FAILURE_RESPONSE_BODY_CAPTURE_BYTES,
  sanitizeFailureResponseBodyExcerpt,
} from '../utils/responseBodySanitizer'
import {
  DnsLookupFn,
  ResolvedAddress,
  createPinnedLookup,
  defaultDnsLookup,
  validateAndResolveTargetUrl,
} from '../utils/ssrf'
import { classifyCheckOutcome } from './healthClassification'

const MAX_REDIRECTS = 5
const MAX_RESPONSE_BYTES = 1024 * 1024 // 1 MB cap per check
const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308])
const SENSITIVE_REDIRECT_STRIP_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'x-api-key',
])

export interface ExecuteHttpCheckInput {
  url: string
  method: HttpMethod
  headers: Record<string, string>
  body?: string
  bodyFormat?: RequestBodyFormat
  requestBody?: ResolvedRequestBody
  secretValues?: string[]
  expectedStatusCode: number
  timeoutMs: number
  responseTimeThresholdMs: number
  captureFailureResponseBody?: boolean
}

export interface HttpCheckOptions {
  dnsLookup?: DnsLookupFn
  maxResponseBytes?: number
  maxRedirects?: number
}

function sanitizeHeadersForRequest(
  headers: Record<string, string>,
  stripSensitive: boolean,
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(headers)) {
    const trimmedKey = key.trim()
    if (!trimmedKey) continue
    if (stripSensitive && SENSITIVE_REDIRECT_STRIP_HEADERS.has(trimmedKey.toLowerCase())) {
      continue
    }
    out[trimmedKey] = value
  }
  return out
}

const BODY_ALLOWED_METHODS = new Set<HttpMethod>([
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'OPTIONS',
])

function performSingleRequest(params: {
  url: URL
  resolvedAddresses: ResolvedAddress[]
  method: HttpMethod
  headers: Record<string, string>
  body?: string
  bodyFormat?: RequestBodyFormat
  requestBody?: ResolvedRequestBody
  timeoutMs: number
  maxResponseBytes: number
  captureResponseBody: boolean
  bodySecrets: string[]
}): Promise<{
  statusCode: number
  locationHeader?: string
  responseSizeBytes: number
  sanitizedResponseBodyExcerpt: string | null
}> {
  return new Promise((resolve, reject) => {
    const {
      url,
      resolvedAddresses,
      method,
      headers,
      body,
      bodyFormat,
      requestBody,
      timeoutMs,
      maxResponseBytes,
      captureResponseBody,
      bodySecrets,
    } = params
    const isHttps = url.protocol === 'https:'
    const transport = isHttps ? https : http

    const requestHeaders: Record<string, string> = {
      'user-agent': 'API-Sentinel-Monitor/0.1',
      accept: '*/*',
      ...headers,
    }

    let payload: Buffer | null = null
    let automaticContentType: string | null = null
    let forceContentType: string | null = null
    try {
      const resolved = resolveRequestPayload({
        method,
        headers: requestHeaders,
        requestBody,
        legacyBody: body,
        legacyBodyFormat: bodyFormat,
      })
      payload = resolved.payload
      automaticContentType = resolved.automaticContentType
      forceContentType = resolved.forceContentType
    } catch (err) {
      reject(err instanceof Error ? err : new Error('Invalid request payload'))
      return
    }

    if (forceContentType) {
      for (const existingKey of Object.keys(requestHeaders)) {
        if (existingKey.toLowerCase() === 'content-type') {
          delete requestHeaders[existingKey]
        }
      }
      requestHeaders['content-type'] = forceContentType
    } else if (
      automaticContentType &&
      !Object.keys(requestHeaders).some((key) => key.toLowerCase() === 'content-type')
    ) {
      requestHeaders['content-type'] = automaticContentType
    }

    if (payload !== null && !Object.keys(requestHeaders).some((k) => k.toLowerCase() === 'content-length')) {
      requestHeaders['content-length'] = String(payload.byteLength)
    }

    let settled = false
    let receivedBytes = 0
    let capturedBodyBytes = 0
    let capturedBodyTruncated = false
    const bodyChunks: Buffer[] = []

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
        method,
        headers: requestHeaders,
        lookup: createPinnedLookup(resolvedAddresses),
        servername: isHttps ? url.hostname : undefined,
        timeout: timeoutMs,
      },
      (res) => {
        const contentLengthHeader = res.headers['content-length']
        const contentTypeHeader = res.headers['content-type']
        const contentType = Array.isArray(contentTypeHeader) ? contentTypeHeader[0] : contentTypeHeader
        const contentEncodingHeader = res.headers['content-encoding']
        const contentEncoding = Array.isArray(contentEncodingHeader)
          ? contentEncodingHeader[0]
          : contentEncodingHeader
        const canCaptureResponseBody =
          captureResponseBody &&
          (!contentEncoding || contentEncoding.toLowerCase() === 'identity') &&
          Boolean(
            contentType &&
              (/^text\/plain(?:;|$)/i.test(contentType) ||
                /^application\/(?:[a-z0-9!#$&^_.+-]+\+)?json(?:;|$)/i.test(contentType)),
          )
        // HEAD responses carry no body; Content-Length describes the GET representation size
        if (contentLengthHeader && method !== 'HEAD') {
          const declaredSize = Number(contentLengthHeader)
          if (Number.isFinite(declaredSize) && declaredSize > maxResponseBytes) {
            res.destroy()
            req.destroy()
            finishError(new Error(`Response exceeded ${maxResponseBytes} byte limit`))
            return
          }
        }

        res.on('data', (chunk: Buffer) => {
          receivedBytes += chunk.byteLength
          if (canCaptureResponseBody) {
            const remainingCaptureBytes =
              MAX_FAILURE_RESPONSE_BODY_CAPTURE_BYTES - capturedBodyBytes
            if (remainingCaptureBytes > 0) {
              const capturedChunk = chunk.subarray(0, remainingCaptureBytes)
              bodyChunks.push(Buffer.from(capturedChunk))
              capturedBodyBytes += capturedChunk.byteLength
            }
            if (chunk.byteLength > remainingCaptureBytes) {
              capturedBodyTruncated = true
            }
          }
          if (receivedBytes > maxResponseBytes) {
            res.destroy()
            req.destroy()
            finishError(new Error(`Response exceeded ${maxResponseBytes} byte limit`))
          }
        })

        res.on('end', () => {
          if (settled) return
          settled = true
          const location = Array.isArray(res.headers.location)
            ? res.headers.location[0]
            : res.headers.location
          const sanitizedResponseBodyExcerpt =
            canCaptureResponseBody && contentType && bodyChunks.length > 0
              ? sanitizeFailureResponseBodyExcerpt(
                  Buffer.concat(bodyChunks).toString('utf8'),
                  contentType,
                  bodySecrets,
                  capturedBodyTruncated,
                )
              : null
          resolve({
            statusCode: res.statusCode ?? 0,
            locationHeader: location,
            responseSizeBytes: receivedBytes,
            sanitizedResponseBodyExcerpt,
          })
        })

        res.on('error', (err) => {
          finishError(err)
        })
      },
    )

    req.on('timeout', () => {
      req.destroy(new Error(`Request timed out after ${timeoutMs} ms`))
    })

    req.on('error', (err) => {
      finishError(err)
    })

    if (payload && payload.byteLength > 0) {
      req.write(payload)
    }
    req.end()
  })
}

export async function executeHttpCheck(
  input: ExecuteHttpCheckInput,
  options: HttpCheckOptions = {},
): Promise<CheckExecutionResult> {
  const dnsLookup = options.dnsLookup ?? defaultDnsLookup
  const maxResponseBytes = options.maxResponseBytes ?? MAX_RESPONSE_BYTES
  const maxRedirects = options.maxRedirects ?? MAX_REDIRECTS

  const checkedAt = new Date()
  const startedAt = process.hrtime.bigint()
  const deadlineMs = Date.now() + input.timeoutMs

  let currentUrlStr = input.url
  let currentMethod: HttpMethod = input.method
  let currentBody = input.body
  let currentRequestBody = input.requestBody
  let initialOrigin: string | null = null

  try {
    for (let redirectCount = 0; redirectCount <= maxRedirects; redirectCount += 1) {
      const remainingMs = deadlineMs - Date.now()
      if (remainingMs <= 0) {
        throw new Error(`Request timed out after ${input.timeoutMs} ms`)
      }

      const { url, resolvedAddresses } = await validateAndResolveTargetUrl(currentUrlStr, dnsLookup)
      if (initialOrigin === null) {
        initialOrigin = url.origin
      }

      const crossOriginRedirect = url.origin !== initialOrigin
      const headers = sanitizeHeadersForRequest(input.headers, crossOriginRedirect)
      const bodySecrets = [
        ...(input.secretValues ?? []),
        ...Object.entries(input.headers)
          .filter(
            ([name, value]) =>
              value.length >= 4 &&
              /authorization|cookie|secret|token|api[-_]?key|credential/i.test(name),
          )
          .map(([, value]) => value),
      ]

      const response = await performSingleRequest({
        url,
        resolvedAddresses,
        method: currentMethod,
        headers,
        body: currentBody,
        bodyFormat: input.bodyFormat,
        requestBody: currentRequestBody,
        timeoutMs: remainingMs,
        maxResponseBytes,
        captureResponseBody: input.captureFailureResponseBody === true,
        bodySecrets,
      })

      if (REDIRECT_STATUS_CODES.has(response.statusCode) && response.locationHeader) {
        if (redirectCount >= maxRedirects) {
          throw new Error(`Exceeded maximum redirect limit (${maxRedirects})`)
        }
        const nextUrl = new URL(response.locationHeader, url)
        currentUrlStr = nextUrl.toString()

        if (response.statusCode === 303 || ((response.statusCode === 301 || response.statusCode === 302) && currentMethod === 'POST')) {
          currentMethod = 'GET'
          currentBody = undefined
          currentRequestBody = undefined
        }
        continue
      }

      const elapsedMs = Math.max(1, Math.round(Number(process.hrtime.bigint() - startedAt) / 1_000_000))
      const classification = classifyCheckOutcome({
        expectedStatusCode: input.expectedStatusCode,
        responseTimeThresholdMs: input.responseTimeThresholdMs,
        statusCode: response.statusCode,
        responseTimeMs: elapsedMs,
      })

      const errorCategory: CheckErrorCategory | null =
        classification.outcome === 'failed'
          ? (response.statusCode === 401 || response.statusCode === 403) &&
            Object.keys(input.headers).some((k) => k.toLowerCase() === 'authorization')
            ? 'auth'
            : 'availability'
          : null

      return {
        checkedAt,
        statusCode: response.statusCode,
        responseTimeMs: elapsedMs,
        outcome: classification.outcome,
        error: classification.error ? redactSecrets(classification.error) : null,
        errorCategory,
        responseSizeBytes: response.responseSizeBytes,
        ...(classification.outcome === 'failed' && response.sanitizedResponseBodyExcerpt
          ? { sanitizedResponseBodyExcerpt: response.sanitizedResponseBodyExcerpt }
          : {}),
      }
    }

    throw new Error(`Exceeded maximum redirect limit (${maxRedirects})`)
  } catch (err) {
    const rawMessage =
      err instanceof SsrfError
        ? `SSRF protection blocked request: ${err.message}`
        : err instanceof Error
          ? err.message
          : 'Unknown request error'
    const authSecrets = Object.entries(input.headers)
      .filter(([k]) => k.toLowerCase() === 'authorization')
      .map(([, v]) => v)
    const message = redactSecrets(rawMessage, [...authSecrets, ...(input.secretValues ?? [])])

    const classification = classifyCheckOutcome({
      expectedStatusCode: input.expectedStatusCode,
      responseTimeThresholdMs: input.responseTimeThresholdMs,
      statusCode: null,
      responseTimeMs: null,
      error: message,
    })

    return {
      checkedAt,
      statusCode: null,
      responseTimeMs: null,
      outcome: classification.outcome,
      error: classification.error,
      errorCategory: err instanceof SsrfError || err instanceof ValidationError ? 'config' : 'availability',
    }
  }
}
