export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const
export type HttpMethod = (typeof HTTP_METHODS)[number]
export type RequestBodyFormat = 'none' | 'json' | 'text' | 'urlencoded'
export type RequestBodyMode = 'none' | 'raw' | 'form_data' | 'urlencoded' | 'binary'
export type RawBodySubtype = 'json' | 'text' | 'xml' | 'custom'
export type MonitoringIntervalMinutes = 5 | 10 | 30 | 60
export type CheckOutcome = 'operational' | 'degraded' | 'failed'
export type EndpointHealthStatus = CheckOutcome | 'pending'
export type CheckErrorCategory = 'availability' | 'auth' | 'config'
export type IncidentCategory = 'availability' | 'auth'
export type EndpointAuthMode = 'none' | 'static_bearer' | 'refresh_token'
export type RefreshProtocol = 'oauth2_form' | 'custom_json'
export type CredentialAuthStatus = 'ready' | 'refreshing' | 'reauthorization_required'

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
export type OverviewRange = '24h' | '7d' | '30d'
export type WorkspaceType = 'personal' | 'shared'
export type WorkspaceRole = 'owner' | 'member'
export type InvitationStatus = 'pending' | 'accepted' | 'declined'

export interface UserItem {
  id: string
  firstName?: string
  lastName?: string
  name: string
  email: string
  phone?: string
  defaultWorkspaceId?: string | null
  createdAt: string
}

export interface WorkspaceItem {
  id: string
  name: string
  type: WorkspaceType
  role: WorkspaceRole
  isPersonal: boolean
  aiAnalysisEnabled?: boolean
  memberCount: number
  joinedAt: string
  createdAt: string
}

export interface WorkspaceMemberItem {
  userId: string
  name: string
  email: string
  role: WorkspaceRole
  isPersonal: boolean
  joinedAt: string
}

export interface InvitationItem {
  id: string
  workspaceId: string
  workspaceName: string
  workspaceType: WorkspaceType
  invitedEmail: string
  invitedBy: {
    id: string
    name: string
    email: string
  } | null
  role: 'member'
  status: InvitationStatus
  isExpired: boolean
  expiresAt: string
  respondedAt: string | null
  createdAt: string
}

export interface AuthSessionPayload {
  user: UserItem
  workspaces: WorkspaceItem[]
  activeWorkspaceId: string | null
  pendingInvitations: InvitationItem[]
}

export type EndpointAuthItem =
  | { mode: 'none' }
  | { mode: 'static_bearer'; hasBearerToken: boolean }
  | {
      mode: 'refresh_token'
      refreshProtocol?: RefreshProtocol
      responseMapping?: TokenResponseMapping | null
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

export type EndpointAuthPayload =
  | { mode: 'none' }
  | {
      mode: 'static_bearer'
      bearerToken?: string
      keepExisting?: boolean
    }
  | {
      mode: 'refresh_token'
      refreshProtocol?: RefreshProtocol
      responseMapping?: TokenResponseMapping | null
      tokenUrl: string
      clientId?: string
      clientSecret?: string
      keepExistingClientSecret?: boolean
      clearClientSecret?: boolean
      refreshToken?: string
      keepExistingRefreshToken?: boolean
    }

export interface EndpointHeaderItem {
  name: string
  value?: string
  isSecret: boolean
  hasValue?: boolean
  keepExisting?: boolean
}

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

export interface FormDataFieldPayload {
  id?: string
  key: string
  type: 'text' | 'file'
  value?: string
  fileName?: string
  contentType?: string
  dataBase64?: string
  isSecret?: boolean
  keepExisting?: boolean
}

export interface UrlEncodedFieldPayload {
  id?: string
  key: string
  value?: string
  isSecret?: boolean
  keepExisting?: boolean
}

export interface BinaryBodyPayload {
  fileName?: string
  contentType?: string
  dataBase64?: string
  isSecret?: boolean
  keepExisting?: boolean
}

export type RequestBodyPayload =
  | { mode: 'none' }
  | {
      mode: 'raw'
      raw: {
        subtype: RawBodySubtype
        contentType?: string
        content: string
      }
    }
  | {
      mode: 'form_data'
      formData: FormDataFieldPayload[]
    }
  | {
      mode: 'urlencoded'
      urlencoded: UrlEncodedFieldPayload[]
    }
  | {
      mode: 'binary'
      binary: BinaryBodyPayload | null
    }

export interface EndpointItem {
  id: string
  workspaceId?: string
  name: string
  url: string
  method: HttpMethod
  headers: EndpointHeaderItem[]
  auth?: EndpointAuthItem
  body: string
  bodyFormat?: RequestBodyFormat
  requestBody?: RequestBodyDTO
  expectedStatusCode: number
  timeoutMs: number
  responseTimeThresholdMs: number
  intervalMinutes: MonitoringIntervalMinutes
  enabled: boolean
  consecutiveFailures: number
  latestCheck: {
    status: EndpointHealthStatus
    checkedAt: string | null
    statusCode: number | null
    responseTimeMs: number | null
    error: string | null
    errorCategory?: CheckErrorCategory | null
  }
  stats?: {
    totalChecks: number
    successRatePercent: number | null
    avgResponseTimeMs: number | null
  }
  createdAt: string
  updatedAt: string
}

export interface CheckResultItem {
  id: string
  endpointId: string
  checkedAt: string
  statusCode: number | null
  responseTimeMs: number | null
  outcome: CheckOutcome
  error: string | null
  errorCategory?: CheckErrorCategory | null
}

export interface IncidentItem {
  id: string
  workspaceId?: string
  endpointId: string
  endpointName: string
  endpointUrl: string
  status: 'open' | 'resolved'
  category?: IncidentCategory
  openedAt: string
  resolvedAt: string | null
  durationMs: number | null
  failedChecksCount: number
  lastFailureReason: string
}

export type AiUnavailableReason =
  | 'disabled_by_server'
  | 'missing_api_key'
  | 'disabled_in_workspace'
  | null

export interface AiStatusItem {
  available: boolean
  serverEnabled: boolean
  configured: boolean
  workspaceEnabled: boolean
  model: string
  includeResponseBody: boolean
  reason: AiUnavailableReason
}

export interface FailureAnalysisEvidenceSummary {
  endpointLabel: string
  method: HttpMethod
  statusCode: number | null
  responseTimeMs: number | null
  errorCategory?: CheckErrorCategory | null
  sanitizedError: string | null
  historySampleCount: number
  patternSummary: string
  responseBodyIncluded: boolean
}

export interface FailureAnalysisItem {
  id: string
  targetType: 'incident' | 'endpoint'
  targetId: string
  endpointId: string
  summary: string
  possibleExplanations: string[]
  suggestedDebuggingSteps: string[]
  hypothesisDisclaimer: string
  model: string
  analyzedAt: string
  cached: boolean
  evidenceSummary: FailureAnalysisEvidenceSummary
}

export interface FailureAnalysisResponse {
  analysis: FailureAnalysisItem | null
  isStale: boolean
}

export interface OverviewResponse {
  range: OverviewRange
  counts: {
    total: number
    enabled: number
    paused: number
    operational: number
    degraded: number
    failed: number
    pending: number
  }
  checks: {
    totalInRange: number
    failedInRange: number
    checksToday: number
    averageResponseTimeMs: number | null
    p95ResponseTimeMs: number | null
    successRatePercent: number | null
  }
  openIncidentsCount: number
  responseTimeSeries: {
    timestamp: string
    label: string
    avgResponseTimeMs: number | null
    p95ResponseTimeMs: number | null
    checkCount: number
    failedCount: number
  }[]
  statusDistribution: {
    '2xx': number
    '3xx': number
    '4xx': number
    '5xx': number
    networkError: number
  }
  recentEndpoints: EndpointItem[]
  recentIncidents: IncidentItem[]
}

export interface EndpointFormPayload {
  name: string
  url: string
  method: HttpMethod
  headers: EndpointHeaderItem[]
  auth?: EndpointAuthPayload
  body: string
  bodyFormat: RequestBodyFormat
  requestBody?: RequestBodyPayload
  expectedStatusCode: number
  timeoutMs: number
  responseTimeThresholdMs: number
  intervalMinutes: MonitoringIntervalMinutes
  enabled?: boolean
}

export interface TestConnectionPayload {
  endpointId?: string
  url: string
  method: HttpMethod
  headers: EndpointHeaderItem[]
  auth?: EndpointAuthPayload
  body?: string
  bodyFormat: RequestBodyFormat
  requestBody?: RequestBodyPayload
  expectedStatusCode: number
  timeoutMs: number
  responseTimeThresholdMs: number
}

export interface TestConnectionResult {
  checkedAt: string
  statusCode: number | null
  responseTimeMs: number | null
  outcome: CheckOutcome
  error: string | null
  errorCategory?: CheckErrorCategory | null
  responseSizeBytes?: number
}

export interface ApiErrorDetail {
  path: string
  message: string
}

export class ApiError extends Error {
  public readonly status: number
  public readonly code: string
  public readonly details?: ApiErrorDetail[]

  constructor(status: number, code: string, message: string, details?: ApiErrorDetail[]) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.details = details
  }
}

const API_BASE_URL =
  (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/+$/, '') || '/api/v1'

let activeWorkspaceIdInMemory: string | null = null

export function setClientWorkspaceId(workspaceId: string | null): void {
  activeWorkspaceIdInMemory = workspaceId && workspaceId.trim() ? workspaceId.trim() : null
}

export function getClientWorkspaceId(): string | null {
  return activeWorkspaceIdInMemory
}

async function requestJson<T>(
  path: string,
  init: RequestInit = {},
  options: { includeWorkspaceHeader?: boolean } = {},
): Promise<T> {
  const headers = new Headers(init.headers)
  if (!headers.has('Content-Type') && init.body !== undefined) {
    headers.set('Content-Type', 'application/json')
  }

  if (options.includeWorkspaceHeader !== false && activeWorkspaceIdInMemory) {
    headers.set('x-workspace-id', activeWorkspaceIdInMemory)
  }

  let response: Response
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      ...init,
      headers,
      credentials: 'include',
    })
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Unable to reach the API Sentinel backend server.')
  }

  if (response.status === 204) {
    return undefined as T
  }

  let payload: unknown = null
  try {
    payload = await response.json()
  } catch {
    payload = null
  }

  if (!response.ok) {
    const errObj =
      payload && typeof payload === 'object' && 'error' in payload
        ? (payload as { error?: { code?: string; message?: string; details?: ApiErrorDetail[] } })
            .error
        : undefined
    throw new ApiError(
      response.status,
      errObj?.code || `HTTP_${response.status}`,
      errObj?.message || `Request failed with status ${response.status}`,
      errObj?.details,
    )
  }

  return payload as T
}

export const apiClient = {
  // Authentication & Session
  register(input: {
    firstName: string
    lastName: string
    email: string
    phoneCountry: string
    phone: string
    password: string
    confirmPassword: string
  }): Promise<AuthSessionPayload> {
    return requestJson<AuthSessionPayload>(
      '/auth/register',
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
      { includeWorkspaceHeader: false },
    )
  },

  login(input: { email: string; password: string }): Promise<AuthSessionPayload> {
    return requestJson<AuthSessionPayload>(
      '/auth/login',
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
      { includeWorkspaceHeader: false },
    )
  },

  logout(): Promise<void> {
    return requestJson<void>(
      '/auth/logout',
      { method: 'POST' },
      { includeWorkspaceHeader: false },
    )
  },

  getSession(): Promise<AuthSessionPayload> {
    return requestJson<AuthSessionPayload>(
      '/auth/me',
      { method: 'GET' },
      { includeWorkspaceHeader: false },
    )
  },

  updateProfile(input: {
    firstName: string
    lastName: string
    phoneCountry: string
    phone: string
  }): Promise<{ user: UserItem }> {
    return requestJson<{ user: UserItem }>(
      '/auth/me',
      {
        method: 'PATCH',
        body: JSON.stringify(input),
      },
      { includeWorkspaceHeader: false },
    )
  },

  // Workspaces & Members
  listWorkspaces(): Promise<{ workspaces: WorkspaceItem[] }> {
    return requestJson<{ workspaces: WorkspaceItem[] }>(
      '/workspaces',
      { method: 'GET' },
      { includeWorkspaceHeader: false },
    )
  },

  createWorkspace(name: string): Promise<{ workspace: WorkspaceItem }> {
    return requestJson<{ workspace: WorkspaceItem }>(
      '/workspaces',
      {
        method: 'POST',
        body: JSON.stringify({ name }),
      },
      { includeWorkspaceHeader: false },
    )
  },

  renameWorkspace(workspaceId: string, name: string): Promise<{ workspace: WorkspaceItem }> {
    return requestJson<{ workspace: WorkspaceItem }>(
      `/workspaces/${encodeURIComponent(workspaceId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ name }),
      },
      { includeWorkspaceHeader: false },
    )
  },

  updateWorkspacePreferences(
    workspaceId: string,
    preferences: { aiAnalysisEnabled: boolean },
  ): Promise<{ workspace: WorkspaceItem }> {
    return requestJson<{ workspace: WorkspaceItem }>(
      `/workspaces/${encodeURIComponent(workspaceId)}/preferences`,
      {
        method: 'PATCH',
        body: JSON.stringify(preferences),
      },
      { includeWorkspaceHeader: false },
    )
  },

  setDefaultWorkspace(workspaceId: string | null): Promise<{ defaultWorkspaceId: string | null }> {
    return requestJson<{ defaultWorkspaceId: string | null }>(
      '/workspaces/default',
      {
        method: 'PATCH',
        body: JSON.stringify({ workspaceId }),
      },
      { includeWorkspaceHeader: false },
    )
  },

  selectWorkspace(
    workspaceId: string,
  ): Promise<{ workspace: WorkspaceItem; activeWorkspaceId: string }> {
    return requestJson<{ workspace: WorkspaceItem; activeWorkspaceId: string }>(
      `/workspaces/${encodeURIComponent(workspaceId)}/select`,
      { method: 'POST' },
      { includeWorkspaceHeader: false },
    )
  },

  deselectWorkspace(): Promise<{ activeWorkspaceId: null }> {
    return requestJson<{ activeWorkspaceId: null }>(
      '/workspaces/deselect',
      { method: 'POST' },
      { includeWorkspaceHeader: false },
    )
  },

  listWorkspaceMembers(workspaceId: string): Promise<{ members: WorkspaceMemberItem[] }> {
    return requestJson<{ members: WorkspaceMemberItem[] }>(
      `/workspaces/${encodeURIComponent(workspaceId)}/members`,
      { method: 'GET' },
      { includeWorkspaceHeader: false },
    )
  },

  removeWorkspaceMember(workspaceId: string, userId: string): Promise<void> {
    return requestJson<void>(
      `/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(userId)}`,
      { method: 'DELETE' },
      { includeWorkspaceHeader: false },
    )
  },

  listWorkspaceInvitations(workspaceId: string): Promise<{ invitations: InvitationItem[] }> {
    return requestJson<{ invitations: InvitationItem[] }>(
      `/workspaces/${encodeURIComponent(workspaceId)}/invitations`,
      { method: 'GET' },
      { includeWorkspaceHeader: false },
    )
  },

  createWorkspaceInvitation(
    workspaceId: string,
    email: string,
  ): Promise<{ invitation: InvitationItem; inviteUrl: string }> {
    return requestJson<{ invitation: InvitationItem; inviteUrl: string }>(
      `/workspaces/${encodeURIComponent(workspaceId)}/invitations`,
      {
        method: 'POST',
        body: JSON.stringify({ email }),
      },
      { includeWorkspaceHeader: false },
    )
  },

  revokeWorkspaceInvitation(workspaceId: string, invitationId: string): Promise<void> {
    return requestJson<void>(
      `/workspaces/${encodeURIComponent(workspaceId)}/invitations/${encodeURIComponent(invitationId)}`,
      { method: 'DELETE' },
      { includeWorkspaceHeader: false },
    )
  },

  // User Invitations
  listPendingInvitations(): Promise<{ invitations: InvitationItem[] }> {
    return requestJson<{ invitations: InvitationItem[] }>(
      '/invitations/pending',
      { method: 'GET' },
      { includeWorkspaceHeader: false },
    )
  },

  getInvitationByToken(token: string): Promise<{ invitation: InvitationItem }> {
    return requestJson<{ invitation: InvitationItem }>(
      `/invitations/token/${encodeURIComponent(token)}`,
      { method: 'GET' },
      { includeWorkspaceHeader: false },
    )
  },

  acceptInvitation(
    invitationId: string,
  ): Promise<{ invitation: InvitationItem; workspace: WorkspaceItem; alreadyAccepted: boolean }> {
    return requestJson<{
      invitation: InvitationItem
      workspace: WorkspaceItem
      alreadyAccepted: boolean
    }>(
      `/invitations/${encodeURIComponent(invitationId)}/accept`,
      { method: 'POST' },
      { includeWorkspaceHeader: false },
    )
  },

  declineInvitation(
    invitationId: string,
  ): Promise<{ invitation: InvitationItem; alreadyDeclined: boolean }> {
    return requestJson<{ invitation: InvitationItem; alreadyDeclined: boolean }>(
      `/invitations/${encodeURIComponent(invitationId)}/decline`,
      { method: 'POST' },
      { includeWorkspaceHeader: false },
    )
  },

  acceptInvitationByToken(
    token: string,
  ): Promise<{ invitation: InvitationItem; workspace: WorkspaceItem; alreadyAccepted: boolean }> {
    return requestJson<{
      invitation: InvitationItem
      workspace: WorkspaceItem
      alreadyAccepted: boolean
    }>(
      `/invitations/token/${encodeURIComponent(token)}/accept`,
      { method: 'POST' },
      { includeWorkspaceHeader: false },
    )
  },

  declineInvitationByToken(
    token: string,
  ): Promise<{ invitation: InvitationItem; alreadyDeclined: boolean }> {
    return requestJson<{ invitation: InvitationItem; alreadyDeclined: boolean }>(
      `/invitations/token/${encodeURIComponent(token)}/decline`,
      { method: 'POST' },
      { includeWorkspaceHeader: false },
    )
  },

  // Workspace-scoped Monitoring APIs
  getOverview(range: OverviewRange = '24h'): Promise<OverviewResponse> {
    return requestJson<OverviewResponse>(`/overview?range=${encodeURIComponent(range)}`)
  },

  listEndpoints(filters?: {
    search?: string
    method?: string
    status?: string
  }): Promise<{ endpoints: EndpointItem[]; total: number }> {
    const params = new URLSearchParams()
    if (filters?.search?.trim()) params.set('search', filters.search.trim())
    if (filters?.method && filters.method !== 'ALL') params.set('method', filters.method)
    if (filters?.status && filters.status !== 'ALL') params.set('status', filters.status)
    const qs = params.toString()
    return requestJson<{ endpoints: EndpointItem[]; total: number }>(
      `/endpoints${qs ? `?${qs}` : ''}`,
    )
  },

  createEndpoint(payload: EndpointFormPayload): Promise<{ endpoint: EndpointItem }> {
    return requestJson<{ endpoint: EndpointItem }>('/endpoints', {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  },

  updateEndpoint(
    id: string,
    payload: Partial<EndpointFormPayload>,
  ): Promise<{ endpoint: EndpointItem }> {
    return requestJson<{ endpoint: EndpointItem }>(`/endpoints/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    })
  },

  pauseEndpoint(id: string): Promise<{ endpoint: EndpointItem }> {
    return requestJson<{ endpoint: EndpointItem }>(`/endpoints/${encodeURIComponent(id)}/pause`, {
      method: 'POST',
    })
  },

  resumeEndpoint(id: string): Promise<{ endpoint: EndpointItem }> {
    return requestJson<{ endpoint: EndpointItem }>(`/endpoints/${encodeURIComponent(id)}/resume`, {
      method: 'POST',
    })
  },

  deleteEndpoint(id: string): Promise<void> {
    return requestJson<void>(`/endpoints/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    })
  },

  getEndpointChecks(id: string, limit = 20): Promise<{ checks: CheckResultItem[] }> {
    return requestJson<{ checks: CheckResultItem[] }>(
      `/endpoints/${encodeURIComponent(id)}/checks?limit=${limit}`,
    )
  },

  testConnection(payload: TestConnectionPayload): Promise<{ result: TestConnectionResult }> {
    return requestJson<{ result: TestConnectionResult }>('/endpoints/test-connection', {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  },

  testRefresh(payload: {
    endpointId?: string
    timeoutMs?: number
    auth: Extract<EndpointAuthPayload, { mode: 'refresh_token' }>
  }): Promise<{ result: TestRefreshResult }> {
    return requestJson<{ result: TestRefreshResult }>('/endpoints/test-refresh', {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  },

  listIncidents(filters?: {
    status?: 'all' | 'open' | 'resolved'
    limit?: number
  }): Promise<{ incidents: IncidentItem[]; openCount: number; totalCount: number }> {
    const params = new URLSearchParams()
    if (filters?.status) params.set('status', filters.status)
    if (filters?.limit) params.set('limit', String(filters.limit))
    const qs = params.toString()
    return requestJson<{ incidents: IncidentItem[]; openCount: number; totalCount: number }>(
      `/incidents${qs ? `?${qs}` : ''}`,
    )
  },

  getAiStatus(): Promise<{ status: AiStatusItem }> {
    return requestJson<{ status: AiStatusItem }>('/ai/status')
  },

  getIncidentAnalysis(incidentId: string): Promise<FailureAnalysisResponse> {
    return requestJson<FailureAnalysisResponse>(
      `/incidents/${encodeURIComponent(incidentId)}/analysis`,
    )
  },

  analyzeIncident(
    incidentId: string,
    options?: { forceRefresh?: boolean },
  ): Promise<{ analysis: FailureAnalysisItem }> {
    return requestJson<{ analysis: FailureAnalysisItem }>(
      `/incidents/${encodeURIComponent(incidentId)}/analysis`,
      {
        method: 'POST',
        body: JSON.stringify({ forceRefresh: Boolean(options?.forceRefresh) }),
      },
    )
  },

  getEndpointAnalysis(endpointId: string): Promise<FailureAnalysisResponse> {
    return requestJson<FailureAnalysisResponse>(
      `/endpoints/${encodeURIComponent(endpointId)}/analysis`,
    )
  },

  analyzeEndpointFailure(
    endpointId: string,
    options?: { checkId?: string; forceRefresh?: boolean },
  ): Promise<{ analysis: FailureAnalysisItem }> {
    return requestJson<{ analysis: FailureAnalysisItem }>(
      `/endpoints/${encodeURIComponent(endpointId)}/analysis`,
      {
        method: 'POST',
        body: JSON.stringify({
          ...(options?.checkId ? { checkId: options.checkId } : {}),
          forceRefresh: Boolean(options?.forceRefresh),
        }),
      },
    )
  },
}
