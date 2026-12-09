import crypto from 'node:crypto'
import {
  HttpMethod,
  RawBodySubtype,
  RequestBodyFormat,
  ResolvedFormDataField,
  ResolvedRequestBody,
} from '../types/monitoring'
import { ValidationError } from './errors'

export const MAX_REQUEST_BODY_BYTES = 65536 // 64 KB combined payload limit

const BODY_ALLOWED_METHODS = new Set<HttpMethod>([
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'OPTIONS',
])

const MEDIA_TYPE_REGEX =
  /^[a-zA-Z0-9!#$&^_.+-]+\/[a-zA-Z0-9!#$&^_.+-]+(?:\s*;\s*[a-zA-Z0-9!#$&^_.+-]+=(?:[a-zA-Z0-9!#$&^_.+-]+|"[^"\r\n]*"))*$/

const CANONICAL_BASE64_REGEX =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/

/**
 * Strips directory paths, quotes, and control characters so temporary browser paths
 * (e.g. C:\fakepath\report.pdf) are never persisted or emitted in multipart headers.
 */
export function sanitizeFileName(rawName: string): string {
  const base = rawName.trim().replace(/^.*[\\/]/, '')
  const cleaned = base.replace(/[\r\n\0"]/g, '').trim()
  return (cleaned || 'file').slice(0, 255)
}

export function isValidMediaType(value: string): boolean {
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 256) return false
  if (trimmed.includes('\r') || trimmed.includes('\n')) return false
  return MEDIA_TYPE_REGEX.test(trimmed)
}

export function hasBoundaryParameter(contentType: string): boolean {
  return /(?:^|;)\s*boundary\s*=/i.test(contentType)
}

export function isMultipartMediaType(contentType: string): boolean {
  return /^multipart\/[a-zA-Z0-9!#$&^_.+-]+/i.test(contentType.trim())
}

export function decodeBase64Payload(rawBase64: string): Buffer {
  const normalized = rawBase64.replace(/\s+/g, '')
  if (normalized.length === 0) {
    return Buffer.alloc(0)
  }
  if (normalized.length % 4 !== 0 || !CANONICAL_BASE64_REGEX.test(normalized)) {
    throw new ValidationError('Invalid base64 file payload')
  }
  return Buffer.from(normalized, 'base64')
}

export function getDefaultRawContentType(
  subtype: RawBodySubtype,
  customContentType?: string,
): string | null {
  if (subtype === 'json') return 'application/json'
  if (subtype === 'text') return 'text/plain; charset=utf-8'
  if (subtype === 'xml') return 'application/xml'
  const trimmed = customContentType?.trim() ?? ''
  return trimmed.length > 0 ? trimmed : null
}

export function serializeUrlEncodedFields(fields: Array<{ key: string; value: string }>): string {
  const params = new URLSearchParams()
  for (const field of fields) {
    if (!field.key.trim()) continue
    params.append(field.key, field.value)
  }
  return params.toString()
}

export function parseLegacyUrlEncoded(raw: string): Array<{ key: string; value: string }> {
  if (!raw) return []
  const params = new URLSearchParams(raw)
  const fields: Array<{ key: string; value: string }> = []
  for (const [key, value] of params.entries()) {
    fields.push({ key, value })
  }
  return fields
}

function escapeDispositionParam(value: string): string {
  return value.replace(/[\r\n\0]/g, '').replace(/"/g, '%22')
}

export function generateMultipartBoundary(): string {
  return `----APISentinelBoundary${crypto.randomBytes(12).toString('hex')}`
}

export function buildMultipartBody(
  fields: ResolvedFormDataField[],
  boundary: string = generateMultipartBoundary(),
): { boundary: string; body: Buffer } {
  const chunks: Buffer[] = []
  const crlf = Buffer.from('\r\n', 'utf8')

  for (const field of fields) {
    if (!field.key.trim()) continue
    const safeName = escapeDispositionParam(field.key.trim())
    chunks.push(Buffer.from(`--${boundary}\r\n`, 'utf8'))

    if (field.type === 'file') {
      const safeFileName = escapeDispositionParam(sanitizeFileName(field.fileName))
      const partContentType =
        field.contentType && isValidMediaType(field.contentType)
          ? field.contentType.trim()
          : 'application/octet-stream'
      chunks.push(
        Buffer.from(
          `Content-Disposition: form-data; name="${safeName}"; filename="${safeFileName}"\r\n`,
          'utf8',
        ),
      )
      chunks.push(Buffer.from(`Content-Type: ${partContentType}\r\n\r\n`, 'utf8'))
      chunks.push(field.data)
      chunks.push(crlf)
    } else {
      chunks.push(Buffer.from(`Content-Disposition: form-data; name="${safeName}"\r\n\r\n`, 'utf8'))
      chunks.push(Buffer.from(field.value, 'utf8'))
      chunks.push(crlf)
    }
  }

  chunks.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'))
  return {
    boundary,
    body: Buffer.concat(chunks),
  }
}

export function calculateResolvedPayloadBytes(body: ResolvedRequestBody): number {
  if (body.mode === 'none') return 0
  if (body.mode === 'raw') {
    return Buffer.byteLength(body.content, 'utf8')
  }
  if (body.mode === 'urlencoded') {
    const active = body.fields.filter((f) => f.key.trim().length > 0)
    if (active.length === 0) return 0
    return Buffer.byteLength(serializeUrlEncodedFields(active), 'utf8')
  }
  if (body.mode === 'binary') {
    return body.data.byteLength
  }
  let total = 0
  for (const field of body.fields) {
    if (!field.key.trim()) continue
    total += Buffer.byteLength(field.key.trim(), 'utf8')
    if (field.type === 'text') {
      total += Buffer.byteLength(field.value, 'utf8')
    } else {
      total += field.data.byteLength
    }
  }
  return total
}

export function validateMultipartContentTypeHeader(headers: Array<{ name: string; value?: string }>): void {
  for (const header of headers) {
    if (header.name.trim().toLowerCase() !== 'content-type') continue
    const val = (header.value ?? '').trim()
    if (!val) continue
    if (hasBoundaryParameter(val)) {
      throw new ValidationError(
        'Custom Content-Type cannot specify a boundary for form-data; a matching boundary is generated automatically.',
      )
    }
    if (!isMultipartMediaType(val)) {
      throw new ValidationError(
        'Custom Content-Type for form-data must be a multipart/* media type without a boundary parameter.',
      )
    }
  }
}

export function resolveRequestPayload(params: {
  method: HttpMethod
  headers: Record<string, string>
  requestBody?: ResolvedRequestBody
  legacyBody?: string
  legacyBodyFormat?: RequestBodyFormat
}): {
  payload: Buffer | null
  automaticContentType: string | null
  forceContentType: string | null
} {
  const { method, headers, requestBody, legacyBody, legacyBodyFormat } = params
  const canSendBody = BODY_ALLOWED_METHODS.has(method)
  if (!canSendBody) {
    return { payload: null, automaticContentType: null, forceContentType: null }
  }

  const customContentTypeEntry = Object.entries(headers).find(
    ([key]) => key.toLowerCase() === 'content-type',
  )
  const customContentType = customContentTypeEntry?.[1]?.trim() || null

  // Preserve exact legacy execution when callers invoke executeHttpCheck without structured requestBody
  if (!requestBody) {
    const payload = legacyBody && legacyBody.length > 0 ? Buffer.from(legacyBody, 'utf8') : null
    if (!payload) {
      return { payload: null, automaticContentType: null, forceContentType: null }
    }
    const automaticContentType =
      !customContentType && legacyBodyFormat === 'json'
        ? 'application/json'
        : !customContentType && legacyBodyFormat === 'text'
          ? 'text/plain; charset=utf-8'
          : !customContentType && legacyBodyFormat === 'urlencoded'
            ? 'application/x-www-form-urlencoded'
            : null
    return { payload, automaticContentType, forceContentType: null }
  }

  if (requestBody.mode === 'none') {
    return { payload: null, automaticContentType: null, forceContentType: null }
  }

  if (requestBody.mode === 'raw') {
    if (!requestBody.content || requestBody.content.length === 0) {
      return { payload: null, automaticContentType: null, forceContentType: null }
    }
    const payload = Buffer.from(requestBody.content, 'utf8')
    const automaticContentType = customContentType
      ? null
      : getDefaultRawContentType(requestBody.subtype, requestBody.contentType)
    return { payload, automaticContentType, forceContentType: null }
  }

  if (requestBody.mode === 'urlencoded') {
    const activeFields = requestBody.fields.filter((f) => f.key.trim().length > 0)
    if (activeFields.length === 0) {
      return { payload: null, automaticContentType: null, forceContentType: null }
    }
    const encoded = serializeUrlEncodedFields(activeFields)
    const payload = Buffer.from(encoded, 'utf8')
    const automaticContentType = customContentType ? null : 'application/x-www-form-urlencoded'
    return { payload, automaticContentType, forceContentType: null }
  }

  if (requestBody.mode === 'binary') {
    if (!requestBody.fileName && requestBody.data.byteLength === 0) {
      return { payload: null, automaticContentType: null, forceContentType: null }
    }
    const automaticContentType = customContentType
      ? null
      : requestBody.contentType && isValidMediaType(requestBody.contentType)
        ? requestBody.contentType.trim()
        : 'application/octet-stream'
    return {
      payload: requestBody.data,
      automaticContentType,
      forceContentType: null,
    }
  }

  // mode === 'form_data'
  const activeFields = requestBody.fields.filter((f) => f.key.trim().length > 0)
  if (activeFields.length === 0) {
    return { payload: null, automaticContentType: null, forceContentType: null }
  }

  const { boundary, body } = buildMultipartBody(activeFields)
  let baseMediaType = 'multipart/form-data'
  if (customContentType) {
    if (hasBoundaryParameter(customContentType) || !isMultipartMediaType(customContentType)) {
      throw new ValidationError(
        'Conflicting Content-Type header for form-data; boundary must be generated per request.',
      )
    }
    baseMediaType = customContentType.replace(/;\s*$/, '')
  }

  return {
    payload: body,
    automaticContentType: null,
    forceContentType: `${baseMediaType}; boundary=${boundary}`,
  }
}

export type MappedLegacyRequestBody =
  | { mode: 'none' }
  | {
      mode: 'raw'
      raw: { subtype: RawBodySubtype; contentType: string; content: string }
    }
  | {
      mode: 'urlencoded'
      urlencoded: Array<{ id: string; key: string; value: string; isSecret: boolean; keepExisting: boolean }>
    }

export function mapLegacyFieldsToRequestBody(
  body: string = '',
  bodyFormat: RequestBodyFormat = 'none',
): MappedLegacyRequestBody {
  if (bodyFormat === 'json') {
    return {
      mode: 'raw',
      raw: { subtype: 'json', contentType: 'application/json', content: body },
    }
  }
  if (bodyFormat === 'text') {
    return {
      mode: 'raw',
      raw: { subtype: 'text', contentType: 'text/plain; charset=utf-8', content: body },
    }
  }
  if (bodyFormat === 'urlencoded') {
    const parsed = parseLegacyUrlEncoded(body)
    return {
      mode: 'urlencoded',
      urlencoded: parsed.map((field, index) => ({
        id: `legacy-${index}`,
        key: field.key,
        value: field.value,
        isSecret: false,
        keepExisting: false,
      })),
    }
  }
  if (body.length > 0) {
    return {
      mode: 'raw',
      raw: { subtype: 'custom', contentType: '', content: body },
    }
  }
  return { mode: 'none' }
}

export function mapRequestBodyToLegacySummary(input: {
  mode: 'none' | 'raw' | 'form_data' | 'urlencoded' | 'binary'
  raw?: { subtype: RawBodySubtype; contentType?: string; content: string }
  urlencoded?: Array<{ key: string; value?: string }>
}): { body: string; bodyFormat: RequestBodyFormat } {
  if (input.mode === 'raw' && input.raw) {
    const subtype = input.raw.subtype
    return {
      body: input.raw.content,
      bodyFormat: subtype === 'json' ? 'json' : 'text',
    }
  }
  if (input.mode === 'urlencoded') {
    return {
      body: '',
      bodyFormat: 'urlencoded',
    }
  }
  return {
    body: '',
    bodyFormat: 'none',
  }
}
