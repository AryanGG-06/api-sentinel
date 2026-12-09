export const ALLOWED_HTTP_METHODS = [
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
] as const
export type HttpMethod = (typeof ALLOWED_HTTP_METHODS)[number]

export const REQUEST_BODY_FORMATS = ['none', 'json', 'text', 'urlencoded'] as const
export type RequestBodyFormat = (typeof REQUEST_BODY_FORMATS)[number]

export const REQUEST_BODY_MODES = ['none', 'raw', 'form_data', 'urlencoded', 'binary'] as const
export type RequestBodyMode = (typeof REQUEST_BODY_MODES)[number]

export const RAW_BODY_SUBTYPES = ['json', 'text', 'xml', 'custom'] as const
export type RawBodySubtype = (typeof RAW_BODY_SUBTYPES)[number]

export interface FormDataFieldDTO {
  id: string
  key: string
  type: 'text' | 'file'
  value?: string
  fileName?: string
  contentType?: string
  sizeBytes?: number
  isSecret: boolean
  hasValue: boolean
}

export interface UrlEncodedFieldDTO {
  id: string
  key: string
  value?: string
  isSecret: boolean
  hasValue: boolean
}

export interface BinaryBodyDTO {
  fileName: string
  contentType: string
  sizeBytes: number
  isSecret: boolean
  hasValue: boolean
}

export interface RequestBodyDTO {
  mode: RequestBodyMode
  raw?: {
    subtype: RawBodySubtype
    contentType: string
    content: string
  }
  formData?: FormDataFieldDTO[]
  urlencoded?: UrlEncodedFieldDTO[]
  binary?: BinaryBodyDTO | null
}

export type ResolvedFormDataField =
  | {
      key: string
      type: 'text'
      value: string
    }
  | {
      key: string
      type: 'file'
      fileName: string
      contentType: string
      data: Buffer
    }

export type ResolvedRequestBody =
  | { mode: 'none' }
  | {
      mode: 'raw'
      subtype: RawBodySubtype
      contentType: string
      content: string
    }
  | {
      mode: 'form_data'
      fields: ResolvedFormDataField[]
    }
  | {
      mode: 'urlencoded'
      fields: Array<{ key: string; value: string }>
    }
  | {
      mode: 'binary'
      fileName: string
      contentType: string
      data: Buffer
    }

export const ALLOWED_INTERVAL_MINUTES = [5, 10, 30, 60] as const
export type MonitoringIntervalMinutes = (typeof ALLOWED_INTERVAL_MINUTES)[number]

export type CheckOutcome = 'operational' | 'degraded' | 'failed'
export type EndpointHealthStatus = CheckOutcome | 'pending'
export type CheckErrorCategory = 'availability' | 'auth' | 'config'
export type IncidentCategory = 'availability' | 'auth'

export const ALLOWED_AUTH_MODES = ['none', 'static_bearer', 'refresh_token'] as const
export type EndpointAuthMode = (typeof ALLOWED_AUTH_MODES)[number]

export const REFRESH_PROTOCOLS = ['oauth2_form', 'custom_json'] as const
export type RefreshProtocol = (typeof REFRESH_PROTOCOLS)[number]

export interface TokenResponseMapping {
  accessTokenPath: string
  refreshTokenPath?: string | null
  expiresInPath?: string | null
  tokenTypePath?: string | null
}

export interface TestRefreshResult {
  ok: boolean
  checkedAt: string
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
  error: string | null
  errorCategory: CheckErrorCategory | null
}

export type CredentialAuthStatus = 'ready' | 'refreshing' | 'reauthorization_required'

export type EndpointAuthDTO =
  | { mode: 'none' }
  | { mode: 'static_bearer'; hasBearerToken: boolean }
  | {
      mode: 'refresh_token'
      refreshProtocol: RefreshProtocol
      responseMapping: TokenResponseMapping | null
      credentialId: string
      tokenUrl: string
      clientId: string
      hasClientSecret: boolean
      hasRefreshToken: boolean
      hasAccessToken: boolean
      status: CredentialAuthStatus
      accessTokenExpiresAt: string | null
      refreshTokenExpiresAt: string | null
      lastRefreshedAt: string | null
      lastError: string | null
    }

export interface EndpointHeaderDTO {
  name: string
  value?: string
  isSecret: boolean
  hasValue?: boolean
}

export interface CheckExecutionResult {
  checkedAt: Date
  statusCode: number | null
  responseTimeMs: number | null
  outcome: CheckOutcome
  error: string | null
  errorCategory?: CheckErrorCategory | null
  responseSizeBytes?: number
  sanitizedResponseBodyExcerpt?: string | null
}
