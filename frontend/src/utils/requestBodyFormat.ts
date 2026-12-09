import type {
  EndpointHeaderItem,
  EndpointItem,
  HttpMethod,
  RawBodySubtype,
  RequestBodyFormat,
  RequestBodyMode,
  RequestBodyPayload,
} from '../api/client'

export const MAX_REQUEST_BODY_BYTES = 65536 // 64 KB combined payload limit

const MEDIA_TYPE_REGEX =
  /^[a-zA-Z0-9!#$&^_.+-]+\/[a-zA-Z0-9!#$&^_.+-]+(?:\s*;\s*[a-zA-Z0-9!#$&^_.+-]+=(?:[a-zA-Z0-9!#$&^_.+-]+|"[^"\r\n]*"))*$/

export const REQUEST_BODY_MODE_OPTIONS: {
  value: RequestBodyMode
  label: string
}[] = [
  { value: 'none', label: 'None' },
  { value: 'raw', label: 'Raw' },
  { value: 'form_data', label: 'Form-data' },
  { value: 'urlencoded', label: 'x-www-form-urlencoded' },
  { value: 'binary', label: 'Binary' },
]

export const RAW_BODY_SUBTYPE_OPTIONS: {
  value: RawBodySubtype
  label: string
  contentType: string
}[] = [
  { value: 'json', label: 'JSON (application/json)', contentType: 'application/json' },
  { value: 'text', label: 'Plain text (text/plain)', contentType: 'text/plain; charset=utf-8' },
  { value: 'xml', label: 'XML (application/xml)', contentType: 'application/xml' },
  { value: 'custom', label: 'Custom media type', contentType: '' },
]

export const REQUEST_BODY_FORMAT_OPTIONS: {
  value: RequestBodyFormat
  label: string
}[] = [
  { value: 'json', label: 'JSON (application/json)' },
  { value: 'text', label: 'Plain text (text/plain)' },
  { value: 'urlencoded', label: 'URL-encoded form' },
  { value: 'none', label: 'No automatic Content-Type' },
]

export interface EditableHeaderRow {
  name: string
  value: string
  isSecret: boolean
  enabled: boolean
  keepExisting: boolean
  hasSavedSecret: boolean
}

export interface EditableFormDataRow {
  id: string
  key: string
  type: 'text' | 'file'
  value: string
  fileName: string
  contentType: string
  dataBase64: string
  sizeBytes: number
  isSecret: boolean
  keepExisting: boolean
  hasSavedValue: boolean
}

export interface EditableUrlEncodedRow {
  id: string
  key: string
  value: string
  isSecret: boolean
  keepExisting: boolean
  hasSavedSecret: boolean
}

export interface EditableBinaryBody {
  fileName: string
  contentType: string
  dataBase64: string
  sizeBytes: number
  isSecret: boolean
  keepExisting: boolean
  hasSavedValue: boolean
}

export interface EditableRequestBodyState {
  mode: RequestBodyMode
  rawSubtype: RawBodySubtype
  rawCustomContentType: string
  rawContent: string
  formData: EditableFormDataRow[]
  urlencoded: EditableUrlEncodedRow[]
  binary: EditableBinaryBody | null
}

let rowCounter = 0
export function createRowId(prefix = 'row'): string {
  rowCounter += 1
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `${prefix}-${Date.now()}-${rowCounter}`
}

export function createEmptyFormDataRow(): EditableFormDataRow {
  return {
    id: createRowId('fd'),
    key: '',
    type: 'text',
    value: '',
    fileName: '',
    contentType: '',
    dataBase64: '',
    sizeBytes: 0,
    isSecret: false,
    keepExisting: false,
    hasSavedValue: false,
  }
}

export function createEmptyUrlEncodedRow(): EditableUrlEncodedRow {
  return {
    id: createRowId('ue'),
    key: '',
    value: '',
    isSecret: false,
    keepExisting: false,
    hasSavedSecret: false,
  }
}

export function createInitialRequestBodyState(
  endpoint?: EndpointItem | null,
  defaultMode: RequestBodyMode = 'none',
): EditableRequestBodyState {
  const dto = endpoint?.requestBody
  if (dto) {
    if (dto.mode === 'none') {
      return {
        mode: 'none',
        rawSubtype: 'json',
        rawCustomContentType: '',
        rawContent: '',
        formData: [createEmptyFormDataRow()],
        urlencoded: [createEmptyUrlEncodedRow()],
        binary: null,
      }
    }
    if (dto.mode === 'raw') {
      const subtype = dto.raw?.subtype ?? 'json'
      return {
        mode: 'raw',
        rawSubtype: subtype,
        rawCustomContentType: subtype === 'custom' ? dto.raw?.contentType ?? '' : '',
        rawContent: dto.raw?.content ?? '',
        formData: [createEmptyFormDataRow()],
        urlencoded: [createEmptyUrlEncodedRow()],
        binary: null,
      }
    }
    if (dto.mode === 'form_data') {
      const rows: EditableFormDataRow[] = (dto.formData ?? []).map((item) => ({
        id: item.id || createRowId('fd'),
        key: item.key,
        type: item.type,
        value: item.type === 'text' && !item.isSecret ? item.value ?? '' : '',
        fileName: item.fileName ?? '',
        contentType: item.contentType ?? '',
        dataBase64: '',
        sizeBytes: item.sizeBytes ?? 0,
        isSecret: item.isSecret,
        keepExisting: Boolean(item.hasValue && (item.type === 'file' || item.isSecret)),
        hasSavedValue: Boolean(item.hasValue),
      }))
      return {
        mode: 'form_data',
        rawSubtype: 'json',
        rawCustomContentType: '',
        rawContent: '',
        formData: rows.length > 0 ? rows : [createEmptyFormDataRow()],
        urlencoded: [createEmptyUrlEncodedRow()],
        binary: null,
      }
    }
    if (dto.mode === 'urlencoded') {
      const rows: EditableUrlEncodedRow[] = (dto.urlencoded ?? []).map((item) => ({
        id: item.id || createRowId('ue'),
        key: item.key,
        value: item.isSecret ? '' : item.value ?? '',
        isSecret: item.isSecret,
        keepExisting: Boolean(item.isSecret && item.hasValue),
        hasSavedSecret: Boolean(item.isSecret && item.hasValue),
      }))
      return {
        mode: 'urlencoded',
        rawSubtype: 'json',
        rawCustomContentType: '',
        rawContent: '',
        formData: [createEmptyFormDataRow()],
        urlencoded: rows.length > 0 ? rows : [createEmptyUrlEncodedRow()],
        binary: null,
      }
    }
    if (dto.mode === 'binary') {
      return {
        mode: 'binary',
        rawSubtype: 'json',
        rawCustomContentType: '',
        rawContent: '',
        formData: [createEmptyFormDataRow()],
        urlencoded: [createEmptyUrlEncodedRow()],
        binary: dto.binary
          ? {
              fileName: dto.binary.fileName,
              contentType: dto.binary.contentType || 'application/octet-stream',
              dataBase64: '',
              sizeBytes: dto.binary.sizeBytes,
              isSecret: dto.binary.isSecret,
              keepExisting: Boolean(dto.binary.hasValue),
              hasSavedValue: Boolean(dto.binary.hasValue),
            }
          : null,
      }
    }
  }

  if (endpoint) {
    const legacyFormat = endpoint.bodyFormat ?? 'none'
    const legacyBody = endpoint.body ?? ''
    if (legacyFormat === 'json' || legacyFormat === 'text') {
      return {
        mode: 'raw',
        rawSubtype: legacyFormat,
        rawCustomContentType: '',
        rawContent: legacyBody,
        formData: [createEmptyFormDataRow()],
        urlencoded: [createEmptyUrlEncodedRow()],
        binary: null,
      }
    }
    if (legacyFormat === 'urlencoded') {
      const params = new URLSearchParams(legacyBody)
      const rows: EditableUrlEncodedRow[] = []
      params.forEach((value, key) => {
        rows.push({
          id: createRowId('ue'),
          key,
          value,
          isSecret: false,
          keepExisting: false,
          hasSavedSecret: false,
        })
      })
      return {
        mode: 'urlencoded',
        rawSubtype: 'json',
        rawCustomContentType: '',
        rawContent: '',
        formData: [createEmptyFormDataRow()],
        urlencoded: rows.length > 0 ? rows : [createEmptyUrlEncodedRow()],
        binary: null,
      }
    }
    if (legacyBody.length > 0) {
      return {
        mode: 'raw',
        rawSubtype: 'custom',
        rawCustomContentType: '',
        rawContent: legacyBody,
        formData: [createEmptyFormDataRow()],
        urlencoded: [createEmptyUrlEncodedRow()],
        binary: null,
      }
    }
  }

  return {
    mode: defaultMode,
    rawSubtype: 'json',
    rawCustomContentType: '',
    rawContent: '',
    formData: [createEmptyFormDataRow()],
    urlencoded: [createEmptyUrlEncodedRow()],
    binary: null,
  }
}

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

function uint8ArrayToBase64(bytes: Uint8Array): string {
  if (bytes.byteLength === 0) return ''
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.byteLength; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize)
    binary += String.fromCharCode(...chunk)
  }
  return btoa(binary)
}

function readBlobArrayBuffer(file: File): Promise<ArrayBuffer> {
  if (typeof file.arrayBuffer === 'function') {
    return file.arrayBuffer()
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(reader.result)
      } else {
        reject(new Error('Unable to read file buffer'))
      }
    }
    reader.onerror = () => reject(reader.error ?? new Error('Unable to read file'))
    reader.readAsArrayBuffer(file)
  })
}

export async function readFileAsPayload(file: File): Promise<{
  fileName: string
  contentType: string
  dataBase64: string
  sizeBytes: number
}> {
  if (file.size > MAX_REQUEST_BODY_BYTES) {
    throw new Error(
      `File "${sanitizeFileName(file.name)}" (${formatByteSize(file.size)}) exceeds the 64 KB combined request body limit.`,
    )
  }
  const buffer = await readBlobArrayBuffer(file)
  const bytes = new Uint8Array(buffer)
  return {
    fileName: sanitizeFileName(file.name),
    contentType: file.type && isValidMediaType(file.type) ? file.type : 'application/octet-stream',
    dataBase64: uint8ArrayToBase64(bytes),
    sizeBytes: bytes.byteLength,
  }
}

export function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  return `${kb.toFixed(kb >= 10 ? 1 : 2)} KB`
}

const textEncoder = new TextEncoder()

export function utf8ByteLength(value: string): number {
  return textEncoder.encode(value).byteLength
}

export function serializeUrlEncodedRows(rows: EditableUrlEncodedRow[]): string {
  const params = new URLSearchParams()
  for (const row of rows) {
    if (!row.key.trim()) continue
    params.append(row.key, row.value)
  }
  return params.toString()
}

export function calculateEditablePayloadBytes(state: EditableRequestBodyState): {
  knownBytes: number
  hasUnknownSecretBytes: boolean
} {
  if (state.mode === 'none') {
    return { knownBytes: 0, hasUnknownSecretBytes: false }
  }
  if (state.mode === 'raw') {
    return { knownBytes: utf8ByteLength(state.rawContent), hasUnknownSecretBytes: false }
  }
  if (state.mode === 'urlencoded') {
    const active = state.urlencoded.filter((r) => r.key.trim().length > 0)
    if (active.length === 0) return { knownBytes: 0, hasUnknownSecretBytes: false }
    const hasUnknownSecretBytes = active.some((r) => r.keepExisting && !r.value)
    return {
      knownBytes: utf8ByteLength(serializeUrlEncodedRows(active)),
      hasUnknownSecretBytes,
    }
  }
  if (state.mode === 'binary') {
    if (!state.binary || (!state.binary.fileName && !state.binary.dataBase64 && !state.binary.keepExisting)) {
      return { knownBytes: 0, hasUnknownSecretBytes: false }
    }
    return {
      knownBytes: state.binary.sizeBytes,
      hasUnknownSecretBytes: false,
    }
  }

  let knownBytes = 0
  let hasUnknownSecretBytes = false
  for (const row of state.formData) {
    if (!row.key.trim()) continue
    knownBytes += utf8ByteLength(row.key.trim())
    if (row.type === 'text') {
      if (row.keepExisting && !row.value) {
        hasUnknownSecretBytes = true
      } else {
        knownBytes += utf8ByteLength(row.value)
      }
    } else {
      knownBytes += row.sizeBytes
    }
  }
  return { knownBytes, hasUnknownSecretBytes }
}

export function getRawSubtypeContentType(subtype: RawBodySubtype, customContentType: string): string | null {
  if (subtype === 'json') return 'application/json'
  if (subtype === 'text') return 'text/plain; charset=utf-8'
  if (subtype === 'xml') return 'application/xml'
  const trimmed = customContentType.trim()
  return trimmed.length > 0 ? trimmed : null
}

export function toRequestBodyPayload(state: EditableRequestBodyState): RequestBodyPayload {
  if (state.mode === 'none') {
    return { mode: 'none' }
  }
  if (state.mode === 'raw') {
    return {
      mode: 'raw',
      raw: {
        subtype: state.rawSubtype,
        contentType: state.rawSubtype === 'custom' ? state.rawCustomContentType.trim() : '',
        content: state.rawContent,
      },
    }
  }
  if (state.mode === 'form_data') {
    return {
      mode: 'form_data',
      formData: state.formData
        .filter((row) => row.key.trim().length > 0)
        .map((row) => {
          if (row.type === 'file') {
            return {
              id: row.id,
              key: row.key.trim(),
              type: 'file' as const,
              fileName: sanitizeFileName(row.fileName),
              contentType: row.contentType.trim() || 'application/octet-stream',
              dataBase64: row.dataBase64,
              isSecret: row.isSecret,
              keepExisting: row.keepExisting && !row.dataBase64,
            }
          }
          return {
            id: row.id,
            key: row.key.trim(),
            type: 'text' as const,
            value: row.value,
            isSecret: row.isSecret,
            keepExisting: row.keepExisting && !row.value,
          }
        }),
    }
  }
  if (state.mode === 'urlencoded') {
    return {
      mode: 'urlencoded',
      urlencoded: state.urlencoded
        .filter((row) => row.key.trim().length > 0)
        .map((row) => ({
          id: row.id,
          key: row.key.trim(),
          value: row.value,
          isSecret: row.isSecret,
          keepExisting: row.keepExisting && !row.value,
        })),
    }
  }
  return {
    mode: 'binary',
    binary:
      state.binary && (state.binary.fileName || state.binary.dataBase64 || state.binary.keepExisting)
        ? {
            fileName: sanitizeFileName(state.binary.fileName),
            contentType: state.binary.contentType.trim() || 'application/octet-stream',
            dataBase64: state.binary.dataBase64,
            isSecret: state.binary.isSecret,
            keepExisting: state.binary.keepExisting && !state.binary.dataBase64,
          }
        : null,
  }
}

export function toLegacyBodyFields(state: EditableRequestBodyState): {
  body: string
  bodyFormat: RequestBodyFormat
} {
  if (state.mode === 'raw') {
    return {
      body: state.rawContent,
      bodyFormat: state.rawSubtype === 'json' ? 'json' : 'text',
    }
  }
  if (state.mode === 'urlencoded') {
    return {
      body: serializeUrlEncodedRows(state.urlencoded),
      bodyFormat: 'urlencoded',
    }
  }
  return {
    body: '',
    bodyFormat: 'none',
  }
}

export function validateRequestBodyState(
  state: EditableRequestBodyState,
  headers: Array<EditableHeaderRow | (EndpointHeaderItem & { enabled?: boolean })>,
): string[] {
  const errors: string[] = []
  const { knownBytes } = calculateEditablePayloadBytes(state)
  if (knownBytes > MAX_REQUEST_BODY_BYTES) {
    errors.push('Combined request body payload must be at most 64 KB.')
  }

  if (
    state.mode === 'raw' &&
    state.rawSubtype === 'custom' &&
    state.rawCustomContentType.trim().length > 0 &&
    !isValidMediaType(state.rawCustomContentType)
  ) {
    errors.push('Custom media type must be a valid MIME type (e.g. application/vnd.api+json).')
  }

  if (state.mode === 'form_data') {
    for (const row of state.formData) {
      const hasKey = row.key.trim().length > 0
      const hasValueOrFile =
        row.type === 'text'
          ? row.value.length > 0 || row.hasSavedValue
          : Boolean(row.fileName || row.dataBase64 || row.hasSavedValue)
      if (!hasKey && hasValueOrFile) {
        errors.push('All non-empty form-data rows must include a field key.')
      }
      if (hasKey && row.type === 'file' && !row.keepExisting && !row.fileName && !row.dataBase64) {
        errors.push(`Select a file for form-data field "${row.key.trim()}".`)
      }
      if (row.type === 'file' && row.contentType.trim() && !isValidMediaType(row.contentType)) {
        errors.push(`Invalid Content-Type for form-data file "${row.key.trim()}".`)
      }
    }

    for (const header of headers) {
      if ('enabled' in header && header.enabled === false) continue
      if (header.name.trim().toLowerCase() !== 'content-type') continue
      const val = (header.value ?? '').trim()
      if (!val) continue
      if (hasBoundaryParameter(val)) {
        errors.push(
          'Custom Content-Type cannot specify a boundary for form-data; a matching boundary is generated automatically.',
        )
      } else if (!isMultipartMediaType(val)) {
        errors.push(
          'Custom Content-Type for form-data must be a multipart/* media type without a boundary parameter.',
        )
      }
    }
  }

  if (state.mode === 'urlencoded') {
    for (const row of state.urlencoded) {
      const hasKey = row.key.trim().length > 0
      const hasValue = row.value.length > 0 || row.hasSavedSecret
      if (!hasKey && hasValue) {
        errors.push('All non-empty URL-encoded rows must include a field key.')
      }
    }
  }

  if (
    state.mode === 'binary' &&
    state.binary &&
    state.binary.contentType.trim().length > 0 &&
    !isValidMediaType(state.binary.contentType)
  ) {
    errors.push('Binary Content-Type must be a valid MIME type.')
  }

  return errors
}

export function resolveHostFromUrl(rawUrl?: string): string | null {
  const trimmed = rawUrl?.trim() ?? ''
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    return parsed.host || null
  } catch {
    return null
  }
}

export interface AutoHeaderEntry {
  name: string
  value: string
  isDynamic: boolean
  isSensitive: boolean
  note: string
}

export function computeEffectiveHeaders(params: {
  url?: string
  method: HttpMethod
  authMode?: 'none' | 'static_bearer' | 'refresh_token'
  headers: Array<{
    name: string
    value?: string
    isSecret?: boolean
    keepExisting?: boolean
    enabled?: boolean
  }>
  requestBody: EditableRequestBodyState
}): {
  autoHeaders: AutoHeaderEntry[]
  conflicts: string[]
  overriddenCustomHeaders: Set<string>
} {
  const { url, method, authMode = 'none', headers, requestBody } = params
  const customMap = new Map<string, string>()
  const conflicts: string[] = []
  const overriddenCustomHeaders = new Set<string>()

  for (const h of headers) {
    if (h.enabled === false) continue
    const key = h.name.trim().toLowerCase()
    if (!key) continue
    customMap.set(key, h.value ?? '')
  }

  const autoHeaders: AutoHeaderEntry[] = []

  if (!customMap.has('host')) {
    const resolvedHost = resolveHostFromUrl(url)
    autoHeaders.push({
      name: 'Host',
      value: resolvedHost ?? 'Calculated when request is sent',
      isDynamic: !resolvedHost,
      isSensitive: false,
      note: resolvedHost
        ? 'Derived from the request URL'
        : 'Calculated when request is sent from the target URL',
    })
  }

  if (authMode === 'static_bearer') {
    if (customMap.has('authorization')) {
      overriddenCustomHeaders.add('authorization')
    }
    autoHeaders.push({
      name: 'Authorization',
      value: 'Bearer ••••••••',
      isDynamic: false,
      isSensitive: true,
      note: 'Masked bearer credential from endpoint authentication',
    })
  } else if (authMode === 'refresh_token') {
    if (customMap.has('authorization')) {
      overriddenCustomHeaders.add('authorization')
    }
    autoHeaders.push({
      name: 'Authorization',
      value: 'Bearer ••••••••',
      isDynamic: true,
      isSensitive: true,
      note: 'OAuth token calculated when request is sent (masked)',
    })
  }

  const canSendBody = method !== 'HEAD'
  const { knownBytes, hasUnknownSecretBytes } = calculateEditablePayloadBytes(requestBody)
  const customContentType = customMap.get('content-type')?.trim() || ''

  let willSendBody = false
  let calculatedContentType: string | null = null
  let isContentTypeDynamic = false
  let contentTypeNote = 'Calculated from the selected body mode'
  let calculatedLengthDisplay: string | null = null
  let isLengthDynamic = false
  let lengthNote = 'Calculated from the encoded request body size'

  if (canSendBody) {
    if (requestBody.mode === 'raw' && requestBody.rawContent.length > 0) {
      willSendBody = true
      calculatedContentType = getRawSubtypeContentType(
        requestBody.rawSubtype,
        requestBody.rawCustomContentType,
      )
      calculatedLengthDisplay = String(knownBytes)
    } else if (requestBody.mode === 'urlencoded') {
      const active = requestBody.urlencoded.filter((r) => r.key.trim().length > 0)
      if (active.length > 0) {
        willSendBody = true
        calculatedContentType = 'application/x-www-form-urlencoded'
        if (hasUnknownSecretBytes) {
          calculatedLengthDisplay = 'Calculated when request is sent'
          isLengthDynamic = true
          lengthNote = 'Calculated when request is sent (includes saved secret)'
        } else {
          calculatedLengthDisplay = String(knownBytes)
        }
      }
    } else if (requestBody.mode === 'binary' && requestBody.binary) {
      const hasFile = Boolean(
        requestBody.binary.fileName || requestBody.binary.dataBase64 || requestBody.binary.keepExisting,
      )
      if (hasFile) {
        willSendBody = true
        calculatedContentType = requestBody.binary.contentType.trim() || 'application/octet-stream'
        calculatedLengthDisplay = String(knownBytes)
      }
    } else if (requestBody.mode === 'form_data') {
      const active = requestBody.formData.filter((r) => r.key.trim().length > 0)
      if (active.length > 0) {
        willSendBody = true
        let hasValidCustomMultipart = false
        if (customContentType) {
          if (hasBoundaryParameter(customContentType)) {
            conflicts.push(
              'Custom Content-Type cannot specify a boundary for form-data; a fresh matching boundary is generated per request.',
            )
          } else if (!isMultipartMediaType(customContentType)) {
            conflicts.push(
              'Custom Content-Type for form-data must be a multipart/* media type without a boundary parameter.',
            )
          } else {
            hasValidCustomMultipart = true
            overriddenCustomHeaders.add('content-type')
          }
        }
        if (!hasValidCustomMultipart) {
          calculatedContentType = 'multipart/form-data; boundary=<calculated when request is sent>'
          isContentTypeDynamic = true
          contentTypeNote = 'Fresh multipart boundary calculated when request is sent'
        }

        calculatedLengthDisplay = 'Calculated when request is sent'
        isLengthDynamic = true
        lengthNote = hasUnknownSecretBytes
          ? 'Calculated when request is sent (includes saved secret and multipart boundary)'
          : 'Calculated when request is sent (depends on generated multipart boundary)'
      }
    }
  }

  if (willSendBody && calculatedContentType && !customContentType) {
    autoHeaders.push({
      name: 'Content-Type',
      value: calculatedContentType,
      isDynamic: isContentTypeDynamic,
      isSensitive: false,
      note: contentTypeNote,
    })
  } else if (willSendBody && calculatedContentType && requestBody.mode === 'form_data' && conflicts.length > 0) {
    autoHeaders.push({
      name: 'Content-Type',
      value: calculatedContentType,
      isDynamic: isContentTypeDynamic,
      isSensitive: false,
      note: contentTypeNote,
    })
  }

  if (willSendBody && calculatedLengthDisplay !== null && !customMap.has('content-length')) {
    autoHeaders.push({
      name: 'Content-Length',
      value: calculatedLengthDisplay,
      isDynamic: isLengthDynamic,
      isSensitive: false,
      note: lengthNote,
    })
  }

  if (!customMap.has('user-agent')) {
    autoHeaders.push({
      name: 'User-Agent',
      value: 'API-Sentinel-Monitor/0.1',
      isDynamic: false,
      isSensitive: false,
      note: 'API Sentinel user agent',
    })
  }

  if (!customMap.has('accept')) {
    autoHeaders.push({
      name: 'Accept',
      value: '*/*',
      isDynamic: false,
      isSensitive: false,
      note: 'Default Accept header sent by API Sentinel',
    })
  }

  return { autoHeaders, conflicts, overriddenCustomHeaders }
}

export function getActiveHeadersCount(params: {
  url?: string
  method: HttpMethod
  authMode?: 'none' | 'static_bearer' | 'refresh_token'
  headers: EditableHeaderRow[]
  requestBody: EditableRequestBodyState
}): number {
  const { autoHeaders } = computeEffectiveHeaders(params)
  const activeCustomCount = params.headers.filter(
    (h) => h.enabled && h.name.trim().length > 0,
  ).length
  return autoHeaders.length + activeCustomCount
}
