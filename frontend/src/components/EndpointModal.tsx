import { FormEvent, ReactNode, useState } from 'react'
import {
  ApiError,
  EndpointAuthMode,
  EndpointAuthPayload,
  EndpointFormPayload,
  EndpointHeaderItem,
  EndpointItem,
  HTTP_METHODS,
  HttpMethod,
  MonitoringIntervalMinutes,
  RefreshProtocol,
  TestConnectionResult,
  TestRefreshResult,
  TokenResponseMapping,
  apiClient,
} from '../api/client'
import { formatTimestamp, getAuthStateDisplay } from '../utils/formatters'
import {
  EditableHeaderRow,
  EditableRequestBodyState,
  createInitialRequestBodyState,
  getActiveHeadersCount,
  toLegacyBodyFields,
  toRequestBodyPayload,
  validateRequestBodyState,
} from '../utils/requestBodyFormat'
import { HeadersEditor } from './HeadersEditor'
import { RequestBodyEditor } from './RequestBodyEditor'

export type EndpointModalTab = 'Configuration' | 'Authentication' | 'Headers' | 'Request body'

interface EndpointModalProps {
  endpoint?: EndpointItem | null
  initialTab?: EndpointModalTab
  close: () => void
  onSaved: (endpoint: EndpointItem, isEdit: boolean) => void
  renderCloseIcon: () => ReactNode
  renderPlusIcon: () => ReactNode
  renderZapIcon: () => ReactNode
}

const INTERVAL_OPTIONS: { value: MonitoringIntervalMinutes; label: string }[] = [
  { value: 5, label: 'Every 5 minutes' },
  { value: 10, label: 'Every 10 minutes' },
  { value: 30, label: 'Every 30 minutes' },
  { value: 60, label: 'Every 60 minutes' },
]

type MappingPresetId = 'default' | 'direct_data' | 'top_level' | 'custom'

const DIRECT_DATA_MAPPING: TokenResponseMapping = {
  accessTokenPath: 'data.access_token',
  refreshTokenPath: 'data.refresh_token',
  expiresInPath: 'data.expires_in',
  tokenTypePath: 'data.token_type',
}

const TOP_LEVEL_MAPPING: TokenResponseMapping = {
  accessTokenPath: 'access_token',
  refreshTokenPath: 'refresh_token',
  expiresInPath: 'expires_in',
  tokenTypePath: 'token_type',
}

const DOT_SEGMENT_REGEX = /^[A-Za-z0-9_-]+$/
const FORBIDDEN_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype'])

function isValidDotPath(value: string): boolean {
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 200) return false
  const parts = trimmed.split('.')
  if (parts.length === 0 || parts.length > 10) return false
  return parts.every(
    (seg) => seg.length > 0 && DOT_SEGMENT_REGEX.test(seg) && !FORBIDDEN_SEGMENTS.has(seg),
  )
}

function normalizeMappingValues(m: TokenResponseMapping | null | undefined): TokenResponseMapping | null {
  if (!m) return null
  return {
    accessTokenPath: m.accessTokenPath.trim(),
    refreshTokenPath: m.refreshTokenPath?.trim() || null,
    expiresInPath: m.expiresInPath?.trim() || null,
    tokenTypePath: m.tokenTypePath?.trim() || null,
  }
}

function sameMapping(
  a: TokenResponseMapping | null | undefined,
  b: TokenResponseMapping | null | undefined,
): boolean {
  const na = normalizeMappingValues(a)
  const nb = normalizeMappingValues(b)
  if (na === null && nb === null) return true
  if (na === null || nb === null) return false
  return (
    na.accessTokenPath === nb.accessTokenPath &&
    na.refreshTokenPath === nb.refreshTokenPath &&
    na.expiresInPath === nb.expiresInPath &&
    na.tokenTypePath === nb.tokenTypePath
  )
}

function detectMappingPreset(mapping: TokenResponseMapping | null | undefined): MappingPresetId {
  if (!mapping) return 'default'
  if (sameMapping(mapping, DIRECT_DATA_MAPPING)) return 'direct_data'
  if (sameMapping(mapping, TOP_LEVEL_MAPPING)) return 'top_level'
  return 'custom'
}

function toEditableHeaders(endpoint?: EndpointItem | null): EditableHeaderRow[] {
  if (!endpoint || endpoint.headers.length === 0) {
    return [
      {
        name: '',
        value: '',
        isSecret: false,
        enabled: true,
        keepExisting: false,
        hasSavedSecret: false,
      },
    ]
  }
  return endpoint.headers.map((header) => ({
    name: header.name,
    value: header.isSecret ? '' : header.value ?? '',
    isSecret: header.isSecret,
    enabled: true,
    keepExisting: Boolean(header.isSecret && header.hasValue),
    hasSavedSecret: Boolean(header.isSecret && header.hasValue),
  }))
}

export function EndpointModal({
  endpoint,
  initialTab = 'Configuration',
  close,
  onSaved,
  renderCloseIcon,
  renderPlusIcon,
  renderZapIcon,
}: EndpointModalProps) {
  const isEdit = Boolean(endpoint)
  const [tab, setTab] = useState<EndpointModalTab>(initialTab)

  const [name, setName] = useState(endpoint?.name ?? '')
  const [method, setMethod] = useState<HttpMethod>(endpoint?.method ?? 'GET')
  const [url, setUrl] = useState(endpoint?.url ?? '')
  const [expectedStatusCode, setExpectedStatusCode] = useState(
    String(endpoint?.expectedStatusCode ?? 200),
  )
  const [timeoutMs, setTimeoutMs] = useState(String(endpoint?.timeoutMs ?? 10000))
  const [intervalMinutes, setIntervalMinutes] = useState<MonitoringIntervalMinutes>(
    endpoint?.intervalMinutes ?? 5,
  )
  const [responseTimeThresholdMs, setResponseTimeThresholdMs] = useState(
    String(endpoint?.responseTimeThresholdMs ?? 1000),
  )
  const [enabled, setEnabled] = useState(endpoint?.enabled ?? true)
  const [headers, setHeaders] = useState<EditableHeaderRow[]>(() => toEditableHeaders(endpoint))
  const [requestBody, setRequestBody] = useState<EditableRequestBodyState>(() =>
    createInitialRequestBodyState(endpoint, 'raw'),
  )

  // Authentication state (never persisted in localStorage/sessionStorage)
  const initialAuth = endpoint?.auth
  const [authMode, setAuthMode] = useState<EndpointAuthMode>(initialAuth?.mode ?? 'none')
  const [bearerToken, setBearerToken] = useState('')
  const hasSavedBearerToken = Boolean(
    initialAuth?.mode === 'static_bearer' && initialAuth.hasBearerToken,
  )

  const initialRefreshAuth = initialAuth?.mode === 'refresh_token' ? initialAuth : null
  const [refreshProtocol, setRefreshProtocol] = useState<RefreshProtocol>(
    initialRefreshAuth?.refreshProtocol ?? 'oauth2_form',
  )
  const initialMapping = initialRefreshAuth?.responseMapping ?? null
  const [mappingPreset, setMappingPreset] = useState<MappingPresetId>(() =>
    detectMappingPreset(initialMapping),
  )
  const [accessTokenPath, setAccessTokenPath] = useState(
    initialMapping?.accessTokenPath ?? 'data.access_token',
  )
  const [refreshTokenPath, setRefreshTokenPath] = useState(
    initialMapping?.refreshTokenPath ?? '',
  )
  const [expiresInPath, setExpiresInPath] = useState(initialMapping?.expiresInPath ?? '')
  const [tokenTypePath, setTokenTypePath] = useState(initialMapping?.tokenTypePath ?? '')
  const [tokenUrl, setTokenUrl] = useState(initialRefreshAuth?.tokenUrl ?? '')
  const [clientId, setClientId] = useState(initialRefreshAuth?.clientId ?? '')
  const [clientSecret, setClientSecret] = useState('')
  const hasSavedClientSecret = Boolean(initialRefreshAuth?.hasClientSecret)
  const [clearClientSecret, setClearClientSecret] = useState(false)
  const [refreshToken, setRefreshToken] = useState('')
  const hasSavedRefreshToken = Boolean(initialRefreshAuth?.hasRefreshToken)
  const [replacingRefreshToken, setReplacingRefreshToken] = useState(
    !hasSavedRefreshToken || initialRefreshAuth?.status === 'reauthorization_required',
  )

  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testingRefresh, setTestingRefresh] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [errorDetails, setErrorDetails] = useState<string[]>([])
  const [testResult, setTestResult] = useState<TestConnectionResult | null>(null)
  const [testRefreshResult, setTestRefreshResult] = useState<TestRefreshResult | null>(null)

  const buildAuthPayload = (errorsOut: string[]): EndpointAuthPayload | undefined => {
    if (authMode === 'none') {
      return { mode: 'none' }
    }

    if (authMode === 'static_bearer') {
      const trimmedToken = bearerToken.trim()
      if (!trimmedToken && !hasSavedBearerToken) {
        errorsOut.push('Bearer token is required for Static Bearer authentication.')
        return undefined
      }
      return {
        mode: 'static_bearer',
        bearerToken: bearerToken,
        keepExisting: hasSavedBearerToken && !trimmedToken,
      }
    }

    const trimmedTokenUrl = tokenUrl.trim()
    if (!trimmedTokenUrl) {
      errorsOut.push('Token URL is required for Refreshable Bearer authentication.')
    }

    const trimmedRefresh = refreshToken.trim()
    const keepExistingRefreshToken = hasSavedRefreshToken && !trimmedRefresh
    if (!trimmedRefresh && !keepExistingRefreshToken) {
      errorsOut.push('Refresh token is required for Refreshable Bearer authentication.')
    }

    let responseMapping: TokenResponseMapping | null = null
    if (mappingPreset !== 'default') {
      const trimmedAccess = accessTokenPath.trim()
      if (!isValidDotPath(trimmedAccess)) {
        errorsOut.push(
          'Access token path must use dot-separated property names (e.g. data.access_token).',
        )
      }
      if (refreshTokenPath.trim() && !isValidDotPath(refreshTokenPath)) {
        errorsOut.push(
          'Refresh token path must use dot-separated property names (e.g. data.refresh_token).',
        )
      }
      if (expiresInPath.trim() && !isValidDotPath(expiresInPath)) {
        errorsOut.push(
          'Expiry path must use dot-separated property names (e.g. expires_in or data.expires_in).',
        )
      }
      if (tokenTypePath.trim() && !isValidDotPath(tokenTypePath)) {
        errorsOut.push(
          'Token type path must use dot-separated property names (e.g. token_type).',
        )
      }
      responseMapping = {
        accessTokenPath: trimmedAccess,
        refreshTokenPath: refreshTokenPath.trim() || null,
        expiresInPath: expiresInPath.trim() || null,
        tokenTypePath: tokenTypePath.trim() || null,
      }
    }

    if (errorsOut.length > 0) {
      return undefined
    }

    return {
      mode: 'refresh_token',
      refreshProtocol,
      responseMapping,
      tokenUrl: trimmedTokenUrl,
      clientId: refreshProtocol === 'oauth2_form' ? clientId.trim() : '',
      clientSecret: refreshProtocol === 'oauth2_form' ? clientSecret : '',
      keepExistingClientSecret:
        refreshProtocol === 'oauth2_form' &&
        hasSavedClientSecret &&
        !clientSecret &&
        !clearClientSecret,
      clearClientSecret: refreshProtocol === 'oauth2_form' ? clearClientSecret : true,
      refreshToken,
      keepExistingRefreshToken,
    }
  }

  const buildPayload = (): EndpointFormPayload | null => {
    const trimmedName = name.trim()
    const trimmedUrl = url.trim()
    const parsedStatus = Number(expectedStatusCode)
    const parsedTimeout = Number(timeoutMs)
    const parsedThreshold = Number(responseTimeThresholdMs)

    const localErrors: string[] = []
    if (!trimmedName) localErrors.push('Endpoint name is required.')
    if (!trimmedUrl) localErrors.push('API URL is required.')
    if (!Number.isInteger(parsedStatus) || parsedStatus < 100 || parsedStatus > 599) {
      localErrors.push('Expected HTTP status must be an integer between 100 and 599.')
    }
    if (!Number.isInteger(parsedThreshold) || parsedThreshold < 50 || parsedThreshold > 30000) {
      localErrors.push('Response threshold must be between 50 ms and 30,000 ms.')
    }

    const formattedHeaders: EndpointHeaderItem[] = []
    for (const row of headers) {
      if (!row.enabled) continue
      const hName = row.name.trim()
      if (!hName && !row.value && !row.hasSavedSecret) continue
      if (!hName) {
        localErrors.push('All non-empty header rows must include a header name.')
        continue
      }
      formattedHeaders.push({
        name: hName,
        value: row.value,
        isSecret: row.isSecret,
        keepExisting: row.keepExisting && !row.value,
      })
    }

    const authPayload = buildAuthPayload(localErrors)
    localErrors.push(...validateRequestBodyState(requestBody, headers))

    if (localErrors.length > 0) {
      setErrorMessage(localErrors[0])
      setErrorDetails(localErrors.slice(1))
      return null
    }

    const legacyFields = toLegacyBodyFields(requestBody)

    return {
      name: trimmedName,
      url: trimmedUrl,
      method,
      headers: formattedHeaders,
      auth: authPayload,
      body: legacyFields.body,
      bodyFormat: legacyFields.bodyFormat,
      requestBody: toRequestBodyPayload(requestBody),
      expectedStatusCode: parsedStatus,
      timeoutMs: parsedTimeout,
      responseTimeThresholdMs: parsedThreshold,
      intervalMinutes,
      enabled,
    }
  }

  const handleApiError = (err: unknown) => {
    if (err instanceof ApiError) {
      setErrorMessage(err.message)
      setErrorDetails((err.details ?? []).map((d) => (d.path ? `${d.path}: ${d.message}` : d.message)))
    } else if (err instanceof Error) {
      setErrorMessage(err.message)
      setErrorDetails([])
    } else {
      setErrorMessage('An unexpected error occurred.')
      setErrorDetails([])
    }
  }

  const handleTestConnection = async () => {
    setErrorMessage(null)
    setErrorDetails([])
    setTestResult(null)

    const trimmedUrl = url.trim()
    const parsedStatus = Number(expectedStatusCode) || 200
    const parsedTimeout = Number(timeoutMs) || 10000
    const parsedThreshold = Number(responseTimeThresholdMs) || 1000

    if (!trimmedUrl) {
      setErrorMessage('Enter an API URL before testing the connection.')
      return
    }

    const formattedHeaders: EndpointHeaderItem[] = headers
      .filter((row) => row.enabled && row.name.trim().length > 0)
      .map((row) => ({
        name: row.name.trim(),
        value: row.value,
        isSecret: row.isSecret,
        keepExisting: row.keepExisting && !row.value,
      }))

    const authErrors: string[] = []
    const authPayload = buildAuthPayload(authErrors)
    authErrors.push(...validateRequestBodyState(requestBody, headers))
    if (authErrors.length > 0) {
      setErrorMessage(authErrors[0])
      setErrorDetails(authErrors.slice(1))
      return
    }

    if (authMode === 'refresh_token') {
      const savedProtocol = initialRefreshAuth?.refreshProtocol ?? 'oauth2_form'
      const savedMapping = initialRefreshAuth?.responseMapping ?? null
      const requestedMapping = authPayload?.mode === 'refresh_token' ? authPayload.responseMapping ?? null : null
      const hasUnsavedRefreshAuth =
        !endpoint ||
        !initialRefreshAuth ||
        refreshProtocol !== savedProtocol ||
        !sameMapping(savedMapping, requestedMapping) ||
        tokenUrl.trim() !== initialRefreshAuth.tokenUrl ||
        (refreshProtocol === 'oauth2_form' &&
          (clientId.trim() !== initialRefreshAuth.clientId ||
            clientSecret.length > 0 ||
            clearClientSecret)) ||
        refreshToken.trim().length > 0
      if (hasUnsavedRefreshAuth) {
        setErrorMessage(
          'Save this endpoint and its refresh-token credentials before testing. The provider may rotate refresh tokens, and unsaved credentials cannot store the replacement token.',
        )
        return
      }
    }

    setTesting(true)
    const legacyFields = toLegacyBodyFields(requestBody)
    try {
      const res = await apiClient.testConnection({
        endpointId: endpoint?.id,
        url: trimmedUrl,
        method,
        headers: formattedHeaders,
        auth: authPayload,
        body: legacyFields.body,
        bodyFormat: legacyFields.bodyFormat,
        requestBody: toRequestBodyPayload(requestBody),
        expectedStatusCode: parsedStatus,
        timeoutMs: parsedTimeout,
        responseTimeThresholdMs: parsedThreshold,
      })
      setTestResult(res.result)
    } catch (err) {
      handleApiError(err)
    } finally {
      setTesting(false)
    }
  }

  const handleMappingPresetChange = (nextPreset: MappingPresetId) => {
    setMappingPreset(nextPreset)
    setTestRefreshResult(null)
    if (nextPreset === 'direct_data') {
      setAccessTokenPath(DIRECT_DATA_MAPPING.accessTokenPath)
      setRefreshTokenPath(DIRECT_DATA_MAPPING.refreshTokenPath ?? '')
      setExpiresInPath(DIRECT_DATA_MAPPING.expiresInPath ?? '')
      setTokenTypePath(DIRECT_DATA_MAPPING.tokenTypePath ?? '')
    } else if (nextPreset === 'top_level') {
      setAccessTokenPath(TOP_LEVEL_MAPPING.accessTokenPath)
      setRefreshTokenPath(TOP_LEVEL_MAPPING.refreshTokenPath ?? '')
      setExpiresInPath(TOP_LEVEL_MAPPING.expiresInPath ?? '')
      setTokenTypePath(TOP_LEVEL_MAPPING.tokenTypePath ?? '')
    } else if (nextPreset === 'custom' && !accessTokenPath.trim()) {
      setAccessTokenPath(
        refreshProtocol === 'custom_json' ? 'data.tokens.access_token' : 'access_token',
      )
    }
  }

  const handleTestRefresh = async () => {
    setErrorMessage(null)
    setErrorDetails([])
    setTestRefreshResult(null)

    const authErrors: string[] = []
    const authPayload = buildAuthPayload(authErrors)
    if (authErrors.length > 0 || !authPayload || authPayload.mode !== 'refresh_token') {
      setErrorMessage(authErrors[0] || 'Complete refresh-token fields before testing refresh.')
      setErrorDetails(authErrors.slice(1))
      return
    }

    setTestingRefresh(true)
    try {
      const res = await apiClient.testRefresh({
        endpointId: endpoint?.id,
        timeoutMs: Number(timeoutMs) || 10000,
        auth: authPayload,
      })
      setTestRefreshResult(res.result)
    } catch (err) {
      handleApiError(err)
    } finally {
      setTestingRefresh(false)
    }
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setErrorMessage(null)
    setErrorDetails([])

    const payload = buildPayload()
    if (!payload) return

    setSaving(true)
    try {
      const response = isEdit && endpoint
        ? await apiClient.updateEndpoint(endpoint.id, payload)
        : await apiClient.createEndpoint(payload)
      onSaved(response.endpoint, isEdit)
    } catch (err) {
      handleApiError(err)
    } finally {
      setSaving(false)
    }
  }

  const updateHeaderRow = (index: number, patch: Partial<EditableHeaderRow>) => {
    setHeaders((prev) =>
      prev.map((row, i) => {
        if (i !== index) return row
        const updated = { ...row, ...patch }
        if (patch.value !== undefined && patch.value.length > 0) {
          updated.keepExisting = false
        }
        return updated
      }),
    )
  }

  const removeHeaderRow = (index: number) => {
    setHeaders((prev) => {
      const next = prev.filter((_, i) => i !== index)
      return next.length > 0
        ? next
        : [
            {
              name: '',
              value: '',
              isSecret: false,
              enabled: true,
              keepExisting: false,
              hasSavedSecret: false,
            },
          ]
    })
  }

  const addHeaderRow = () => {
    setHeaders((prev) => [
      ...prev,
      {
        name: '',
        value: '',
        isSecret: false,
        enabled: true,
        keepExisting: false,
        hasSavedSecret: false,
      },
    ])
  }

  const activeHeadersCount = getActiveHeadersCount({
    url,
    method,
    authMode,
    headers,
    requestBody,
  })

  const refreshAuthState = getAuthStateDisplay(initialRefreshAuth ?? undefined)

  return (
    <div className="modal-backdrop" onMouseDown={close}>
      <form className="modal" onMouseDown={(e) => e.stopPropagation()} onSubmit={handleSubmit}>
        <div className="modal-head">
          <div>
            <h2>{isEdit ? 'Edit API endpoint' : 'Add API endpoint'}</h2>
            <p>
              {isEdit
                ? 'Update monitoring configuration, authentication, headers, or interval.'
                : 'Configure an external HTTP/HTTPS endpoint for background monitoring.'}
            </p>
          </div>
          <button type="button" className="icon-btn" onClick={close} aria-label="Close modal">
            {renderCloseIcon()}
          </button>
        </div>

        <div className="tabs modal-tabs">
          {(['Configuration', 'Authentication', 'Headers', 'Request body'] as const).map((item) => (
            <button
              type="button"
              className={tab === item ? 'active' : ''}
              onClick={() => setTab(item)}
              key={item}
            >
              {item}
              {item === 'Authentication' && authMode !== 'none' && (
                <span>
                  {authMode === 'static_bearer'
                    ? 'Bearer'
                    : refreshAuthState?.cssKey === 'reauth'
                      ? '!'
                      : refreshProtocol === 'custom_json'
                        ? 'JSON'
                        : 'OAuth'}
                </span>
              )}
              {item === 'Headers' && activeHeadersCount > 0 && <span>{activeHeadersCount}</span>}
            </button>
          ))}
        </div>

        {errorMessage && (
          <div className="modal-alert error">
            <strong>{errorMessage}</strong>
            {errorDetails.length > 0 && (
              <ul>
                {errorDetails.map((detail) => (
                  <li key={detail}>{detail}</li>
                ))}
              </ul>
            )}
          </div>
        )}

        {testResult && (
          <div className={`modal-alert ${testResult.outcome === 'failed' ? 'error' : 'info'}`}>
            <div className="test-result-row">
              <span className={`status ${testResult.outcome}`}>
                <i />
                {testResult.outcome === 'operational'
                  ? 'Operational'
                  : testResult.outcome === 'degraded'
                    ? 'Degraded'
                    : 'Failed'}
              </span>
              {testResult.statusCode !== null && <b>HTTP {testResult.statusCode}</b>}
              {testResult.responseTimeMs !== null && <span>{testResult.responseTimeMs} ms</span>}
            </div>
            {testResult.error && <p>{testResult.error}</p>}
          </div>
        )}

        {tab === 'Configuration' && (
          <div className="form-grid">
            <label className="wide">
              Endpoint name
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Public Status API"
                required
              />
            </label>

            <label className="wide">
              API URL (http:// or https://)
              <div className="url-field">
                <select value={method} onChange={(e) => setMethod(e.target.value as HttpMethod)}>
                  {HTTP_METHODS.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
                <input
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://api.example.com/v1/health"
                  required
                />
              </div>
            </label>

            <label>
              Expected HTTP status
              <input
                type="number"
                min={100}
                max={599}
                value={expectedStatusCode}
                onChange={(e) => setExpectedStatusCode(e.target.value)}
              />
            </label>

            <label>
              Request timeout
              <select value={timeoutMs} onChange={(e) => setTimeoutMs(e.target.value)}>
                <option value="5000">5 seconds</option>
                <option value="10000">10 seconds</option>
                <option value="15000">15 seconds</option>
                <option value="30000">30 seconds</option>
              </select>
            </label>

            <label>
              Monitoring interval
              <select
                value={String(intervalMinutes)}
                onChange={(e) => setIntervalMinutes(Number(e.target.value) as MonitoringIntervalMinutes)}
              >
                {INTERVAL_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>

            <label>
              Response threshold (ms)
              <input
                type="number"
                min={50}
                max={30000}
                value={responseTimeThresholdMs}
                onChange={(e) => setResponseTimeThresholdMs(e.target.value)}
              />
            </label>

            <label className="wide checkbox-label">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
              />
              <span>Enable background monitoring immediately</span>
            </label>
          </div>
        )}

        {tab === 'Authentication' && (
          <div className="auth-editor">
            <p className="editor-hint">
              Configure monitored endpoint authentication. Credentials are encrypted at rest and
              kept separate from API Sentinel&apos;s own <code>DEV_API_KEY</code>.
            </p>

            <div className="auth-mode-grid">
              {(
                [
                  {
                    value: 'none' as const,
                    title: 'No authentication',
                    desc: 'Monitor endpoint without injecting an Authorization header.',
                  },
                  {
                    value: 'static_bearer' as const,
                    title: 'Static bearer token',
                    desc: 'Send a fixed Authorization: Bearer token on every check.',
                  },
                  {
                    value: 'refresh_token' as const,
                    title: 'Refreshable bearer token',
                    desc: 'OAuth 2.0-compatible refresh flow with rotating refresh tokens.',
                  },
                ] as const
              ).map((option) => (
                <button
                  type="button"
                  key={option.value}
                  className={`auth-mode-card ${authMode === option.value ? 'active' : ''}`}
                  onClick={() => setAuthMode(option.value)}
                >
                  <b>{option.title}</b>
                  <small>{option.desc}</small>
                </button>
              ))}
            </div>

            {authMode === 'static_bearer' && (
              <div className="form-grid auth-subform">
                <label className="wide">
                  Bearer token {hasSavedBearerToken ? '(saved secret encrypted)' : ''}
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={bearerToken}
                    onChange={(e) => setBearerToken(e.target.value)}
                    placeholder={
                      hasSavedBearerToken
                        ? 'Saved secret exists on server — leave blank to keep'
                        : 'Paste bearer token'
                    }
                  />
                </label>
                {hasSavedBearerToken && (
                  <p className="wide editor-hint">
                    A bearer token is currently saved and encrypted. Enter a new token only if you
                    want to replace it.
                  </p>
                )}
              </div>
            )}

            {authMode === 'refresh_token' && (
              <div className="auth-refresh-section">
                {initialRefreshAuth && refreshAuthState && (
                  <div className={`auth-state-box ${refreshAuthState.cssKey}`}>
                    <div className="auth-state-head">
                      <span>Credential state</span>
                      <span className={`auth-pill ${refreshAuthState.cssKey}`}>
                        {refreshAuthState.label}
                      </span>
                    </div>
                    <div className="auth-state-meta">
                      <span>
                        Last refreshed:{' '}
                        <b>
                          {initialRefreshAuth.lastRefreshedAt
                            ? formatTimestamp(initialRefreshAuth.lastRefreshedAt)
                            : 'Not yet refreshed'}
                        </b>
                      </span>
                      {initialRefreshAuth.accessTokenExpiresAt && (
                        <span>
                          Access token expires:{' '}
                          <b>{formatTimestamp(initialRefreshAuth.accessTokenExpiresAt)}</b>
                        </span>
                      )}
                      {initialRefreshAuth.refreshTokenExpiresAt && (
                        <span>
                          Refresh token expires:{' '}
                          <b>{formatTimestamp(initialRefreshAuth.refreshTokenExpiresAt)}</b>
                        </span>
                      )}
                    </div>
                    {initialRefreshAuth.lastError && (
                      <p className="auth-state-error">{initialRefreshAuth.lastError}</p>
                    )}
                  </div>
                )}

                <div className="auth-notice">
                  <strong>
                    {refreshProtocol === 'custom_json'
                      ? 'Custom JSON refresh contract (JWT exp)'
                      : 'Rotating OAuth 2.0 refresh token lifecycle'}
                  </strong>
                  {refreshProtocol === 'custom_json' ? (
                    <p>
                      API Sentinel sends <code>POST</code> (<code>application/json</code>) with{' '}
                      <code>{`{"refresh_token":"<stored>"}`}</code>, validates{' '}
                      <code>success === true</code> and nested{' '}
                      <code>data.tokens.access_token</code>, derives expiry from the JWT{' '}
                      <code>exp</code> claim, and updates the encrypted refresh token only when
                      rotated.
                    </p>
                  ) : (
                    <p>
                      API Sentinel sends <code>POST</code> (
                      <code>application/x-www-form-urlencoded</code>) with{' '}
                      <code>grant_type=refresh_token</code> and persists rotated refresh tokens
                      automatically. Refresh tokens may still expire (via provider absolute expiry or
                      revocation) and require manual replacement here. Replacing credentials preserves
                      all check and incident history. Save new or changed credentials before testing
                      so rotation is persisted.
                    </p>
                  )}
                </div>

                <div className="form-grid auth-subform">
                  <label className="wide">
                    Refresh protocol
                    <select
                      aria-label="Refresh protocol"
                      value={refreshProtocol}
                      onChange={(e) => setRefreshProtocol(e.target.value as RefreshProtocol)}
                    >
                      <option value="oauth2_form">
                        Standard OAuth 2.0 (application/x-www-form-urlencoded)
                      </option>
                      <option value="custom_json">
                        Custom JSON contract (application/json + JWT exp)
                      </option>
                    </select>
                  </label>

                  <label className="wide">
                    Token URL (POST)
                    <input
                      value={tokenUrl}
                      onChange={(e) => setTokenUrl(e.target.value)}
                      placeholder="https://auth.example.com/oauth/token"
                      required
                    />
                  </label>

                  <div className="wide secret-field-group">
                    <div className="secret-field-head">
                      <span>
                        Refresh token{' '}
                        {hasSavedRefreshToken && !refreshToken
                          ? '• Saved secret on server'
                          : ''}
                      </span>
                      {hasSavedRefreshToken && !replacingRefreshToken && (
                        <button
                          type="button"
                          className="text-btn"
                          onClick={() => setReplacingRefreshToken(true)}
                        >
                          Replace refresh token
                        </button>
                      )}
                    </div>
                    {(!hasSavedRefreshToken || replacingRefreshToken) ? (
                      <input
                        type="password"
                        autoComplete="new-password"
                        value={refreshToken}
                        onChange={(e) => setRefreshToken(e.target.value)}
                        placeholder={
                          hasSavedRefreshToken
                            ? 'Paste new refresh token (leave blank to keep existing)'
                            : 'Paste initial refresh token'
                        }
                      />
                    ) : (
                      <div className="saved-secret-pill">
                        <span>Encrypted refresh token stored</span>
                        <small>Click &ldquo;Replace refresh token&rdquo; to rotate manually</small>
                      </div>
                    )}
                  </div>

                  <label className="wide">
                    Response field mapping
                    <select
                      aria-label="Response field mapping"
                      value={mappingPreset}
                      onChange={(e) => handleMappingPresetChange(e.target.value as MappingPresetId)}
                    >
                      <option value="default">
                        {refreshProtocol === 'custom_json'
                          ? 'Default custom JSON (data.tokens.access_token + JWT exp)'
                          : 'Default OAuth 2.0 (access_token, refresh_token, expires_in)'}
                      </option>
                      <option value="direct_data">
                        Direct data.* (data.access_token, data.expires_in)
                      </option>
                      <option value="top_level">
                        Top-level JSON (access_token, refresh_token, expires_in)
                      </option>
                      <option value="custom">Custom dot-path mapping</option>
                    </select>
                  </label>

                  {mappingPreset === 'default' ? (
                    <p className="wide editor-hint">
                      {refreshProtocol === 'custom_json' ? (
                        <>
                          Uses default nested fields: <code>data.tokens.access_token</code>{' '}
                          (JWT <code>exp</code>) and optional <code>data.tokens.refresh_token</code>.
                        </>
                      ) : (
                        <>
                          Uses standard OAuth 2.0 fields: <code>access_token</code>,{' '}
                          <code>refresh_token</code>, and <code>expires_in</code>.
                        </>
                      )}
                    </p>
                  ) : (
                    <>
                      <p className="wide editor-hint">
                        Use dot-separated JSON property paths (for example{' '}
                        <code>data.access_token</code> or <code>data.tokens.access_token</code>).
                        If expiry is omitted or absent, a JWT <code>exp</code> claim is used when
                        available.
                      </p>
                      <label>
                        Access token path (required)
                        <input
                          value={accessTokenPath}
                          onChange={(e) => setAccessTokenPath(e.target.value)}
                          placeholder="data.access_token"
                          required
                        />
                      </label>
                      <label>
                        Refresh token path (optional)
                        <input
                          value={refreshTokenPath}
                          onChange={(e) => setRefreshTokenPath(e.target.value)}
                          placeholder="data.refresh_token"
                        />
                      </label>
                      <label>
                        Expiry path in seconds (optional)
                        <input
                          value={expiresInPath}
                          onChange={(e) => setExpiresInPath(e.target.value)}
                          placeholder="expires_in"
                        />
                      </label>
                      <label>
                        Token type path (optional)
                        <input
                          value={tokenTypePath}
                          onChange={(e) => setTokenTypePath(e.target.value)}
                          placeholder="token_type"
                        />
                      </label>
                    </>
                  )}

                  <div className="wide test-refresh-bar">
                    <button
                      type="button"
                      className="btn secondary"
                      disabled={testingRefresh || saving}
                      onClick={() => void handleTestRefresh()}
                    >
                      {testingRefresh ? 'Testing refresh...' : 'Test refresh'}
                    </button>
                    <span className="editor-hint">
                      Verifies the refresh request and field paths without displaying token values.
                    </span>
                  </div>

                  {testRefreshResult && (
                    <div
                      className={`wide test-refresh-result ${
                        testRefreshResult.ok ? 'info' : 'error'
                      }`}
                      role="status"
                    >
                      <div className="test-result-row">
                        <strong>
                          {testRefreshResult.ok ? 'Refresh fields verified' : 'Refresh check failed'}
                        </strong>
                        {testRefreshResult.statusCode !== null && (
                          <span>HTTP {testRefreshResult.statusCode}</span>
                        )}
                      </div>
                      <div className="test-refresh-fields">
                        <span>
                          Access token:{' '}
                          <b>{testRefreshResult.fields.accessTokenFound ? 'Found' : 'Missing'}</b>
                        </span>
                        <span>
                          Refresh token:{' '}
                          <b>
                            {testRefreshResult.fields.refreshTokenFound
                              ? 'Found'
                              : 'Not returned (keep existing)'}
                          </b>
                        </span>
                        <span>
                          Expiry:{' '}
                          <b>
                            {testRefreshResult.fields.expiryFound
                              ? `Found (${testRefreshResult.fields.expirySource})`
                              : 'Missing'}
                          </b>
                        </span>
                        <span>
                          Token type:{' '}
                          <b>
                            {testRefreshResult.fields.tokenTypeFound
                              ? testRefreshResult.fields.tokenType ?? 'Bearer'
                              : 'Default (Bearer)'}
                          </b>
                        </span>
                      </div>
                      {testRefreshResult.accessTokenExpiresAt && (
                        <small>
                          Derived access-token expiry:{' '}
                          {formatTimestamp(testRefreshResult.accessTokenExpiresAt)}
                        </small>
                      )}
                      {testRefreshResult.jsonKeys.length > 0 && (
                        <small>
                          JSON properties: <code>{testRefreshResult.jsonKeys.join(', ')}</code>
                        </small>
                      )}
                      {testRefreshResult.error && (
                        <p className="test-refresh-error">{testRefreshResult.error}</p>
                      )}
                    </div>
                  )}

                  {refreshProtocol === 'oauth2_form' && (
                    <>
                      <label>
                        Client ID (optional)
                        <input
                          value={clientId}
                          onChange={(e) => setClientId(e.target.value)}
                          placeholder="Optional client_id"
                        />
                      </label>

                      <label>
                        Client secret (optional)
                        <input
                          type="password"
                          autoComplete="new-password"
                          disabled={clearClientSecret}
                          value={clientSecret}
                          onChange={(e) => setClientSecret(e.target.value)}
                          placeholder={
                            hasSavedClientSecret
                              ? 'Saved secret (leave blank to keep)'
                              : 'Optional client_secret'
                          }
                        />
                      </label>

                      {hasSavedClientSecret && (
                        <label className="wide checkbox-label">
                          <input
                            type="checkbox"
                            checked={clearClientSecret}
                            onChange={(e) => {
                              setClearClientSecret(e.target.checked)
                              if (e.target.checked) setClientSecret('')
                            }}
                          />
                          <span>Remove saved client secret</span>
                        </label>
                      )}
                    </>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {tab === 'Headers' && (
          <HeadersEditor
            url={url}
            method={method}
            authMode={authMode}
            headers={headers}
            requestBody={requestBody}
            onAddHeader={addHeaderRow}
            onUpdateHeader={updateHeaderRow}
            onRemoveHeader={removeHeaderRow}
            renderCloseIcon={renderCloseIcon}
            renderPlusIcon={renderPlusIcon}
          />
        )}

        {tab === 'Request body' && (
          <RequestBodyEditor
            method={method}
            value={requestBody}
            headers={headers}
            onChange={setRequestBody}
            renderCloseIcon={renderCloseIcon}
            renderPlusIcon={renderPlusIcon}
          />
        )}

        <div className="modal-actions">
          <button
            type="button"
            className="btn secondary"
            disabled={testing || saving}
            onClick={handleTestConnection}
          >
            {renderZapIcon()}
            {testing ? 'Testing...' : 'Test connection'}
          </button>
          <div>
            <button type="button" className="btn ghost" onClick={close} disabled={saving}>
              Cancel
            </button>
            <button type="submit" className="btn primary" disabled={saving || testing}>
              {saving ? 'Saving...' : isEdit ? 'Save changes' : 'Save endpoint'}
            </button>
          </div>
        </div>
      </form>
    </div>
  )
}
