import { AuthCredentialDocument } from '../models/AuthCredential'
import { EndpointDocument, StoredEndpointAuth, StoredEndpointHeader } from '../models/Endpoint'
import { decryptSecret, isSensitiveHeaderName } from '../utils/crypto'
import {
  decodeBase64Payload,
  mapLegacyFieldsToRequestBody,
  sanitizeFileName,
} from '../utils/requestBody'
import {
  CheckErrorCategory,
  EndpointAuthDTO,
  EndpointHeaderDTO,
  FormDataFieldDTO,
  RequestBodyDTO,
  RequestBodyFormat,
  ResolvedFormDataField,
  ResolvedRequestBody,
  UrlEncodedFieldDTO,
} from '../types/monitoring'

export interface EndpointResponseDTO {
  id: string
  workspaceId: string
  name: string
  url: string
  method: string
  headers: EndpointHeaderDTO[]
  auth: EndpointAuthDTO
  body: string
  bodyFormat: RequestBodyFormat
  requestBody: RequestBodyDTO
  expectedStatusCode: number
  timeoutMs: number
  responseTimeThresholdMs: number
  intervalMinutes: number
  enabled: boolean
  consecutiveFailures: number
  latestCheck: {
    status: string
    checkedAt: string | null
    statusCode: number | null
    responseTimeMs: number | null
    error: string | null
    errorCategory: CheckErrorCategory | null
  }
  createdAt: string
  updatedAt: string
}

export function serializeEndpointAuth(
  auth: StoredEndpointAuth | undefined,
  credential?: AuthCredentialDocument | null,
): EndpointAuthDTO {
  if (!auth || auth.mode === 'none') {
    return { mode: 'none' }
  }

  if (auth.mode === 'static_bearer') {
    return {
      mode: 'static_bearer',
      hasBearerToken: Boolean(auth.encryptedBearerToken),
    }
  }

  if (!credential) {
    return {
      mode: 'refresh_token',
      refreshProtocol: 'oauth2_form',
      responseMapping: null,
      credentialId: auth.credentialId ? String(auth.credentialId) : '',
      tokenUrl: '',
      clientId: '',
      hasClientSecret: false,
      hasRefreshToken: false,
      hasAccessToken: false,
      status: 'reauthorization_required',
      accessTokenExpiresAt: null,
      refreshTokenExpiresAt: null,
      lastRefreshedAt: null,
      lastError: 'Authentication credential record is missing',
    }
  }

  const nowMs = Date.now()
  const isRefreshExpired = Boolean(
    credential.refreshTokenExpiresAt && credential.refreshTokenExpiresAt.getTime() <= nowMs,
  )
  const effectiveStatus = isRefreshExpired ? 'reauthorization_required' : credential.status
  const effectiveError =
    isRefreshExpired && !credential.lastError
      ? 'Refresh token has expired; manual reauthorization is required'
      : credential.lastError ?? null

  return {
    mode: 'refresh_token',
    refreshProtocol: credential.refreshProtocol ?? 'oauth2_form',
    responseMapping: credential.responseMapping
      ? {
          accessTokenPath: credential.responseMapping.accessTokenPath,
          refreshTokenPath: credential.responseMapping.refreshTokenPath ?? null,
          expiresInPath: credential.responseMapping.expiresInPath ?? null,
          tokenTypePath: credential.responseMapping.tokenTypePath ?? null,
        }
      : null,
    credentialId: String(credential._id),
    tokenUrl: credential.tokenUrl,
    clientId: credential.clientId ?? '',
    hasClientSecret: Boolean(credential.encryptedClientSecret),
    hasRefreshToken: Boolean(credential.encryptedRefreshToken),
    hasAccessToken: Boolean(credential.encryptedAccessToken),
    status: effectiveStatus,
    accessTokenExpiresAt: credential.accessTokenExpiresAt
      ? new Date(credential.accessTokenExpiresAt).toISOString()
      : null,
    refreshTokenExpiresAt: credential.refreshTokenExpiresAt
      ? new Date(credential.refreshTokenExpiresAt).toISOString()
      : null,
    lastRefreshedAt: credential.lastRefreshedAt
      ? new Date(credential.lastRefreshedAt).toISOString()
      : null,
    lastError: effectiveError,
  }
}

export function serializeRequestBody(
  doc: Pick<EndpointDocument, 'body' | 'bodyFormat' | 'requestBody'>,
  encryptionKey: Buffer,
): RequestBodyDTO {
  const stored = doc.requestBody
  if (!stored || !stored.mode) {
    const legacy = mapLegacyFieldsToRequestBody(doc.body ?? '', doc.bodyFormat ?? 'none')
    if (legacy.mode === 'urlencoded') {
      return {
        mode: 'urlencoded',
        urlencoded: legacy.urlencoded.map((field) => ({
          id: field.id,
          key: field.key,
          value: field.value,
          isSecret: false,
          hasValue: true,
        })),
      }
    }
    return legacy
  }

  if (stored.mode === 'none') {
    return { mode: 'none' }
  }

  if (stored.mode === 'raw') {
    return {
      mode: 'raw',
      raw: {
        subtype: stored.raw?.subtype ?? 'json',
        contentType: stored.raw?.contentType ?? '',
        content: stored.raw?.content ?? '',
      },
    }
  }

  if (stored.mode === 'form_data') {
    const formData: FormDataFieldDTO[] = (stored.formData ?? []).map((field) => {
      if (field.type === 'file') {
        return {
          id: field.id,
          key: field.key,
          type: 'file',
          fileName: sanitizeFileName(field.fileName ?? 'file'),
          contentType: field.contentType ?? 'application/octet-stream',
          sizeBytes: field.sizeBytes ?? 0,
          isSecret: Boolean(field.isSecret),
          hasValue: Boolean(field.encryptedData),
        }
      }

      if (field.isSecret) {
        return {
          id: field.id,
          key: field.key,
          type: 'text',
          isSecret: true,
          hasValue: Boolean(field.encryptedValue),
        }
      }

      return {
        id: field.id,
        key: field.key,
        type: 'text',
        value: field.encryptedValue ? decryptSecret(field.encryptedValue, encryptionKey) : '',
        isSecret: false,
        hasValue: true,
      }
    })
    return { mode: 'form_data', formData }
  }

  if (stored.mode === 'urlencoded') {
    const urlencoded: UrlEncodedFieldDTO[] = (stored.urlencoded ?? []).map((field) => {
      if (field.isSecret) {
        return {
          id: field.id,
          key: field.key,
          isSecret: true,
          hasValue: Boolean(field.encryptedValue),
        }
      }

      return {
        id: field.id,
        key: field.key,
        value: field.encryptedValue ? decryptSecret(field.encryptedValue, encryptionKey) : '',
        isSecret: false,
        hasValue: true,
      }
    })
    return { mode: 'urlencoded', urlencoded }
  }

  if (stored.mode === 'binary') {
    if (!stored.binary) {
      return { mode: 'binary', binary: null }
    }
    return {
      mode: 'binary',
      binary: {
        fileName: sanitizeFileName(stored.binary.fileName),
        contentType: stored.binary.contentType || 'application/octet-stream',
        sizeBytes: stored.binary.sizeBytes ?? 0,
        isSecret: Boolean(stored.binary.isSecret),
        hasValue: Boolean(stored.binary.encryptedData),
      },
    }
  }

  return { mode: 'none' }
}

/**
 * Serializes an endpoint document for API responses.
 * Sensitive header values, auth secrets, and secret request-body fields/files are NEVER returned.
 */
export function serializeEndpoint(
  doc: EndpointDocument | (Omit<EndpointDocument, 'headers'> & { _id: unknown; headers: StoredEndpointHeader[] }),
  encryptionKey: Buffer,
  credentialsById?: Map<string, AuthCredentialDocument>,
): EndpointResponseDTO {
  const safeHeaders: EndpointHeaderDTO[] = (doc.headers ?? []).map((header) => {
    const isSecret = Boolean(header.isSecret || isSensitiveHeaderName(header.name))
    if (isSecret) {
      return {
        name: header.name,
        isSecret: true,
        hasValue: Boolean(header.encryptedValue),
      }
    }

    return {
      name: header.name,
      value: decryptSecret(header.encryptedValue, encryptionKey),
      isSecret: false,
      hasValue: true,
    }
  })

  const credentialId = doc.auth?.credentialId ? String(doc.auth.credentialId) : null
  const credential = credentialId ? credentialsById?.get(credentialId) ?? null : null

  return {
    id: String(doc._id),
    workspaceId: doc.workspaceId ? String(doc.workspaceId) : '',
    name: doc.name,
    url: doc.url,
    method: doc.method,
    headers: safeHeaders,
    auth: serializeEndpointAuth(doc.auth, credential),
    body: doc.body ?? '',
    bodyFormat: doc.bodyFormat ?? 'none',
    requestBody: serializeRequestBody(doc, encryptionKey),
    expectedStatusCode: doc.expectedStatusCode,
    timeoutMs: doc.timeoutMs,
    responseTimeThresholdMs: doc.responseTimeThresholdMs,
    intervalMinutes: doc.intervalMinutes,
    enabled: doc.enabled,
    consecutiveFailures: doc.consecutiveFailures ?? 0,
    latestCheck: {
      status: doc.latestCheck?.status ?? 'pending',
      checkedAt: doc.latestCheck?.checkedAt ? new Date(doc.latestCheck.checkedAt).toISOString() : null,
      statusCode: doc.latestCheck?.statusCode ?? null,
      responseTimeMs: doc.latestCheck?.responseTimeMs ?? null,
      error: doc.latestCheck?.error ?? null,
      errorCategory: doc.latestCheck?.errorCategory ?? null,
    },
    createdAt: new Date(doc.createdAt).toISOString(),
    updatedAt: new Date(doc.updatedAt).toISOString(),
  }
}

export function decryptHeadersForExecution(
  headers: StoredEndpointHeader[],
  encryptionKey: Buffer,
): Record<string, string> {
  const result: Record<string, string> = {}
  for (const header of headers) {
    result[header.name] = decryptSecret(header.encryptedValue, encryptionKey)
  }
  return result
}

export function decryptRequestBodyForExecution(
  doc: Pick<EndpointDocument, 'requestBody'>,
  encryptionKey: Buffer,
): { requestBody?: ResolvedRequestBody; secrets: string[] } {
  const stored = doc.requestBody
  if (!stored || !stored.mode) {
    return { requestBody: undefined, secrets: [] }
  }

  const secrets: string[] = []

  if (stored.mode === 'none') {
    return { requestBody: { mode: 'none' }, secrets }
  }

  if (stored.mode === 'raw') {
    return {
      requestBody: {
        mode: 'raw',
        subtype: stored.raw?.subtype ?? 'json',
        contentType: stored.raw?.contentType ?? '',
        content: stored.raw?.content ?? '',
      },
      secrets,
    }
  }

  if (stored.mode === 'form_data') {
    const fields: ResolvedFormDataField[] = (stored.formData ?? []).map((field) => {
      if (field.type === 'file') {
        const b64 = field.encryptedData ? decryptSecret(field.encryptedData, encryptionKey) : ''
        if (field.isSecret && b64) secrets.push(b64)
        return {
          key: field.key,
          type: 'file',
          fileName: sanitizeFileName(field.fileName ?? 'file'),
          contentType: field.contentType || 'application/octet-stream',
          data: decodeBase64Payload(b64),
        }
      }
      const value = field.encryptedValue ? decryptSecret(field.encryptedValue, encryptionKey) : ''
      if (field.isSecret && value) secrets.push(value)
      return {
        key: field.key,
        type: 'text',
        value,
      }
    })
    return { requestBody: { mode: 'form_data', fields }, secrets }
  }

  if (stored.mode === 'urlencoded') {
    const fields = (stored.urlencoded ?? []).map((field) => {
      const value = field.encryptedValue ? decryptSecret(field.encryptedValue, encryptionKey) : ''
      if (field.isSecret && value) secrets.push(value)
      return { key: field.key, value }
    })
    return { requestBody: { mode: 'urlencoded', fields }, secrets }
  }

  if (stored.mode === 'binary') {
    if (!stored.binary) {
      return { requestBody: { mode: 'none' }, secrets }
    }
    const b64 = stored.binary.encryptedData
      ? decryptSecret(stored.binary.encryptedData, encryptionKey)
      : ''
    if (stored.binary.isSecret && b64) secrets.push(b64)
    return {
      requestBody: {
        mode: 'binary',
        fileName: sanitizeFileName(stored.binary.fileName),
        contentType: stored.binary.contentType || 'application/octet-stream',
        data: decodeBase64Payload(b64),
      },
      secrets,
    }
  }

  return { requestBody: { mode: 'none' }, secrets }
}
