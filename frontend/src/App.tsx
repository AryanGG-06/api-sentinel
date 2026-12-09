import { FormEvent, ReactNode, useCallback, useEffect, useMemo, useState } from 'react'
import {
  Link,
  NavLink,
  Navigate,
  Outlet,
  Route,
  Routes,
  matchPath,
  useLocation,
  useNavigate,
} from 'react-router-dom'
import {
  AiStatusItem,
  ApiError,
  AuthSessionPayload,
  CheckResultItem,
  EndpointItem,
  HTTP_METHODS,
  HttpMethod,
  IncidentItem,
  InvitationItem,
  OverviewRange,
  OverviewResponse,
  TestConnectionResult,
  UserItem,
  WorkspaceItem,
  apiClient,
  setClientWorkspaceId,
} from './api/client'
import { AuthScreen } from './components/AuthScreen'
import { ConfirmDialog } from './components/ConfirmDialog'
import { EndpointModal, EndpointModalTab } from './components/EndpointModal'
import { FailureAnalysisPanel } from './components/FailureAnalysisPanel'
import { HeadersEditor } from './components/HeadersEditor'
import { ProfileSettingsCard } from './components/ProfileSettingsCard'
import { RequestBodyEditor } from './components/RequestBodyEditor'
import { TeamPage } from './components/TeamPage'
import { WorkspaceChooser } from './components/WorkspaceChooser'
import { WorkspacePreferencesCard } from './components/WorkspacePreferencesCard'
import {
  formatDuration,
  formatRelativeTime,
  formatResponseTime,
  formatTimestamp,
  getAuthStateDisplay,
  getEndpointDisplayStatus,
} from './utils/formatters'
import {
  EditableHeaderRow,
  EditableRequestBodyState,
  createInitialRequestBodyState,
  getActiveHeadersCount,
  toLegacyBodyFields,
  toRequestBodyPayload,
  validateRequestBodyState,
} from './utils/requestBodyFormat'

type Page =
  | 'overview'
  | 'endpoints'
  | 'testing'
  | 'monitoring'
  | 'analytics'
  | 'incidents'
  | 'team'
  | 'settings'

const iconPaths: Record<string, ReactNode> = {
  grid: (
    <>
      <rect x="3" y="3" width="7" height="7" rx="1" />
      <rect x="14" y="3" width="7" height="7" rx="1" />
      <rect x="3" y="14" width="7" height="7" rx="1" />
      <rect x="14" y="14" width="7" height="7" rx="1" />
    </>
  ),
  api: (
    <>
      <path d="M8 9l-4 3 4 3M16 9l4 3-4 3M14 5l-4 14" />
    </>
  ),
  zap: <path d="M13 2L4 14h8l-1 8 9-12h-8l1-8z" />,
  pulse: <path d="M3 12h4l2-7 4 14 2-7h6" />,
  chart: (
    <>
      <path d="M4 19V9M10 19V5M16 19v-7M22 19H2" />
    </>
  ),
  alert: (
    <>
      <path d="M12 3L2.8 19h18.4L12 3z" />
      <path d="M12 9v4M12 16.5v.1" />
    </>
  ),
  bell: (
    <>
      <path d="M18 8a6 6 0 00-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 00.3 1.9l.1.1-2.8 2.8-.1-.1a1.7 1.7 0 00-1.9-.3 1.7 1.7 0 00-1 1.6v.2h-4V21a1.7 1.7 0 00-1-1.6 1.7 1.7 0 00-1.9.3l-.1.1L4.2 17l.1-.1a1.7 1.7 0 00.3-1.9A1.7 1.7 0 003 14H2.8v-4H3a1.7 1.7 0 001.6-1 1.7 1.7 0 00-.3-1.9L4.2 7 7 4.2l.1.1A1.7 1.7 0 009 4.6 1.7 1.7 0 0010 3v-.2h4V3a1.7 1.7 0 001 1.6 1.7 1.7 0 001.9-.3l.1-.1L19.8 7l-.1.1a1.7 1.7 0 00-.3 1.9 1.7 1.7 0 001.6 1h.2v4H21a1.7 1.7 0 00-1.6 1z" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="M20 20l-4-4" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  chevron: <path d="M9 6l6 6-6 6" />,
  users: (
    <>
      <path d="M16 21v-2a4 4 0 00-4-4H6a4 4 0 00-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M22 21v-2a4 4 0 00-3-3.9M16 3.1a4 4 0 010 7.8" />
    </>
  ),
  menu: <path d="M4 6h16M4 12h16M4 18h16" />,
  close: <path d="M5 5l14 14M19 5L5 19" />,
  play: <path d="M8 5l11 7-11 7V5z" />,
  pause: (
    <>
      <rect x="6" y="4" width="4" height="16" rx="1" />
      <rect x="14" y="4" width="4" height="16" rx="1" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  check: <path d="M5 12l4 4L19 6" />,
  arrow: <path d="M5 12h14M14 7l5 5-5 5" />,
  code: <path d="M8 9l-4 3 4 3M16 9l4 3-4 3" />,
  trash: (
    <>
      <path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14" />
    </>
  ),
  refresh: (
    <>
      <path d="M21 12a9 9 0 11-2.64-6.36" />
      <path d="M21 3v6h-6" />
    </>
  ),
}

function Icon({ name, size = 18, className = '' }: { name: string; size?: number; className?: string }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {iconPaths[name]}
    </svg>
  )
}

const DEFAULT_ROUTE = '/overview'

const nav: { page: Page; path: string; label: string; icon: string }[] = [
  { page: 'overview', path: '/overview', label: 'Overview', icon: 'grid' },
  { page: 'endpoints', path: '/endpoints', label: 'API Endpoints', icon: 'api' },
  { page: 'testing', path: '/testing', label: 'Manual Testing', icon: 'zap' },
  { page: 'monitoring', path: '/monitoring', label: 'Automated Monitoring', icon: 'pulse' },
  { page: 'analytics', path: '/analytics', label: 'Analytics', icon: 'chart' },
  { page: 'incidents', path: '/incidents', label: 'Incidents', icon: 'alert' },
  { page: 'team', path: '/team', label: 'Team Members', icon: 'users' },
  { page: 'settings', path: '/settings', label: 'Settings', icon: 'settings' },
]

function findNavItem(pathname: string) {
  return nav.find((item) => Boolean(matchPath({ path: item.path, end: true }, pathname)))
}

function Logo({ compact = false }: { compact?: boolean }) {
  return (
    <div className="logo">
      <span className="logo-mark">
        <span />
      </span>
      {!compact && (
        <span>
          API <b>Sentinel</b>
        </span>
      )}
    </div>
  )
}

function Status({ value, cssKey }: { value: string; cssKey?: string }) {
  const key = (cssKey ?? value).toLowerCase()
  return (
    <span className={`status ${key}`}>
      <i />
      {value}
    </span>
  )
}

function Button({
  children,
  variant = 'primary',
  onClick,
  type = 'button',
  className = '',
  disabled = false,
}: {
  children: ReactNode
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger'
  onClick?: () => void
  type?: 'button' | 'submit'
  className?: string
  disabled?: boolean
}) {
  return (
    <button
      type={type}
      disabled={disabled}
      onClick={onClick}
      className={`btn ${variant} ${className}`}
    >
      {children}
    </button>
  )
}

function CardTitle({
  title,
  subtitle,
  action,
}: {
  title: string
  subtitle?: string
  action?: ReactNode
}) {
  return (
    <div className="card-title">
      <div>
        <h3>{title}</h3>
        {subtitle && <p>{subtitle}</p>}
      </div>
      {action}
    </div>
  )
}

function ErrorBanner({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="error-banner" role="alert">
      <div className="error-banner-text">
        <Icon name="alert" size={16} />
        <span>{message}</span>
      </div>
      {onRetry && (
        <Button variant="secondary" onClick={onRetry}>
          <Icon name="refresh" size={14} />
          Retry
        </Button>
      )}
    </div>
  )
}

function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: string
  title: string
  description: string
  action?: ReactNode
}) {
  return (
    <div className="empty-state">
      <span className="empty-icon">
        <Icon name={icon} size={22} />
      </span>
      <h3>{title}</h3>
      <p>{description}</p>
      {action}
    </div>
  )
}

function LoadingState({ label = 'Loading data...' }: { label?: string }) {
  return (
    <div className="loading-state">
      <span className="spinner" />
      <span>{label}</span>
    </div>
  )
}

function LineChart({
  series,
  tall = false,
  showP95 = false,
}: {
  series: OverviewResponse['responseTimeSeries']
  tall?: boolean
  showP95?: boolean
}) {
  const numericPoints = series
    .map((point, index) => ({ ...point, index }))
    .filter((p) => p.avgResponseTimeMs !== null)

  if (numericPoints.length === 0) {
    return (
      <div className={`line-chart-empty ${tall ? 'tall' : ''}`}>
        <Icon name="pulse" size={20} />
        <p>No check measurements recorded in this period yet.</p>
      </div>
    )
  }

  const maxObserved = Math.max(
    100,
    ...numericPoints.map((p) =>
      Math.max(p.avgResponseTimeMs ?? 0, showP95 ? p.p95ResponseTimeMs ?? 0 : 0),
    ),
  )
  const yMax = Math.ceil(maxObserved / 100) * 100
  const width = 800
  const height = 220
  const denom = Math.max(1, series.length - 1)

  const avgCoords = numericPoints.map((p) => ({
    x: (p.index / denom) * width,
    y: height - ((p.avgResponseTimeMs ?? 0) / yMax) * (height - 16) - 8,
  }))

  const p95Coords = showP95
    ? numericPoints
        .filter((p) => p.p95ResponseTimeMs !== null)
        .map((p) => ({
          x: (p.index / denom) * width,
          y: height - ((p.p95ResponseTimeMs ?? 0) / yMax) * (height - 16) - 8,
        }))
    : []

  const toPath = (coords: { x: number; y: number }[]) =>
    coords.map((c, idx) => `${idx === 0 ? 'M' : 'L'}${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' ')

  const mainPath = toPath(avgCoords)
  const areaPath =
    avgCoords.length > 0
      ? `${mainPath} L${avgCoords[avgCoords.length - 1].x.toFixed(1)} ${height} L${avgCoords[0].x.toFixed(1)} ${height} Z`
      : ''

  const yTicks = [yMax, Math.round(yMax * 0.75), Math.round(yMax * 0.5), Math.round(yMax * 0.25), 0]
  const labelIndices = new Set([0, Math.floor(series.length / 2), series.length - 1])
  const xLabels = series.filter((_, idx) => labelIndices.has(idx) || series.length <= 6)

  return (
    <div className={`line-chart ${tall ? 'tall' : ''}`}>
      <div className="y-labels">
        {yTicks.map((tick) => (
          <span key={tick}>{tick} ms</span>
        ))}
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
        <defs>
          <linearGradient id="fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#6387ff" stopOpacity=".25" />
            <stop offset="1" stopColor="#6387ff" stopOpacity="0" />
          </linearGradient>
        </defs>
        {areaPath && <path className="area" d={areaPath} />}
        {mainPath && <path className="main-line" d={mainPath} />}
        {showP95 && p95Coords.length > 1 && <path className="second-line" d={toPath(p95Coords)} />}
        {avgCoords.length === 1 && (
          <circle cx={avgCoords[0].x} cy={avgCoords[0].y} r="5" fill="#698cff" />
        )}
      </svg>
      <div className="x-labels">
        {xLabels.map((pt) => (
          <span key={pt.timestamp}>{pt.label}</span>
        ))}
      </div>
    </div>
  )
}

function Donut({ counts }: { counts: OverviewResponse['counts'] }) {
  const total = counts.total
  const pct = (value: number) => (total > 0 ? ((value / total) * 100).toFixed(1) : '0.0')

  let background = 'conic-gradient(#1f2a3e 0 100%)'
  if (total > 0) {
    const opEnd = (counts.operational / total) * 100
    const degEnd = opEnd + (counts.degraded / total) * 100
    const failEnd = degEnd + (counts.failed / total) * 100
    background = `conic-gradient(var(--green) 0 ${opEnd}%, var(--amber) ${opEnd}% ${degEnd}%, var(--red) ${degEnd}% ${failEnd}%, #2e3b52 ${failEnd}% 100%)`
  }

  return (
    <div className="donut-wrap">
      <div className="donut" style={{ background }}>
        <div>
          <strong>{total}</strong>
          <span>Endpoints</span>
        </div>
      </div>
      <div className="legend">
        <div>
          <i className="green" />
          <span>Operational</span>
          <b>{counts.operational}</b>
          <small>{pct(counts.operational)}%</small>
        </div>
        <div>
          <i className="amber" />
          <span>Degraded</span>
          <b>{counts.degraded}</b>
          <small>{pct(counts.degraded)}%</small>
        </div>
        <div>
          <i className="red" />
          <span>Failed</span>
          <b>{counts.failed}</b>
          <small>{pct(counts.failed)}%</small>
        </div>
        {(counts.pending > 0 || counts.paused > 0) && (
          <div>
            <i className="muted-dot" />
            <span>Pending / Paused</span>
            <b>{counts.pending + counts.paused}</b>
            <small>{pct(counts.pending + counts.paused)}%</small>
          </div>
        )}
      </div>
    </div>
  )
}

function EndpointTable({
  rows,
  compact = false,
  onEdit,
  onToggleEnabled,
  onDelete,
  onInspectChecks,
  busyEndpointId,
}: {
  rows: EndpointItem[]
  compact?: boolean
  onEdit: (endpoint: EndpointItem, initialTab?: EndpointModalTab) => void
  onToggleEnabled: (endpoint: EndpointItem) => void
  onDelete: (endpoint: EndpointItem) => void
  onInspectChecks?: (endpoint: EndpointItem) => void
  busyEndpointId?: string | null
}) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>API endpoint</th>
            <th>Method</th>
            <th>Status</th>
            <th>Response time</th>
            {!compact && <th>Interval</th>}
            <th>Last checked</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((endpoint) => {
            const displayStatus = getEndpointDisplayStatus(endpoint)
            const authBadge = getAuthStateDisplay(endpoint.auth)
            const isBusy = busyEndpointId === endpoint.id
            return (
              <tr key={endpoint.id}>
                <td>
                  <div className="endpoint-name">
                    <span>
                      <Icon name="api" size={16} />
                    </span>
                    <div>
                      <b>{endpoint.name}</b>
                      <small title={endpoint.url}>{endpoint.url}</small>
                    </div>
                  </div>
                </td>
                <td>
                  <code className={`method ${endpoint.method.toLowerCase()}`}>{endpoint.method}</code>
                </td>
                <td>
                  <div className="status-stack">
                    <Status value={displayStatus.label} cssKey={displayStatus.cssKey} />
                    {authBadge && (
                      <span className={`auth-pill ${authBadge.cssKey}`}>{authBadge.label}</span>
                    )}
                  </div>
                </td>
                <td>
                  <b className="metric">{formatResponseTime(endpoint.latestCheck.responseTimeMs)}</b>
                </td>
                {!compact && <td>{endpoint.intervalMinutes} min</td>}
                <td className="muted">{formatRelativeTime(endpoint.latestCheck.checkedAt)}</td>
                <td>
                  <div className="row-actions">
                    {authBadge?.cssKey === 'reauth' && (
                      <button
                        type="button"
                        className="reauth-btn"
                        title="Replace expired refresh token"
                        onClick={() => onEdit(endpoint, 'Authentication')}
                      >
                        Reauthorize
                      </button>
                    )}
                    {onInspectChecks && endpoint.latestCheck.status === 'failed' && (
                      <button
                        type="button"
                        className="reauth-btn"
                        title="Open AI failure analysis and check history"
                        onClick={() => onInspectChecks(endpoint)}
                      >
                        AI Analysis
                      </button>
                    )}
                    {onInspectChecks && (
                      <button
                        type="button"
                        className="icon-btn"
                        title="View recent check history"
                        onClick={() => onInspectChecks(endpoint)}
                      >
                        <Icon name="clock" size={15} />
                      </button>
                    )}
                    <button
                      type="button"
                      className="icon-btn"
                      disabled={isBusy}
                      title={endpoint.enabled ? 'Pause monitoring' : 'Resume monitoring'}
                      onClick={() => onToggleEnabled(endpoint)}
                    >
                      <Icon name={endpoint.enabled ? 'pause' : 'play'} size={15} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      title="Edit endpoint"
                      onClick={() => onEdit(endpoint)}
                    >
                      <Icon name="settings" size={15} />
                    </button>
                    {!compact && (
                      <button
                        type="button"
                        className="icon-btn danger-icon"
                        disabled={isBusy}
                        title="Delete endpoint"
                        onClick={() => onDelete(endpoint)}
                      >
                        <Icon name="trash" size={15} />
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function Overview({
  overview,
  loading,
  error,
  range,
  setRange,
  openCreateModal,
  onEdit,
  onToggleEnabled,
  onDelete,
  onRetry,
  busyEndpointId,
}: {
  overview: OverviewResponse | null
  loading: boolean
  error: string | null
  range: OverviewRange
  setRange: (r: OverviewRange) => void
  openCreateModal: () => void
  onEdit: (endpoint: EndpointItem, initialTab?: EndpointModalTab) => void
  onToggleEnabled: (endpoint: EndpointItem) => void
  onDelete: (endpoint: EndpointItem) => void
  onRetry: () => void
  busyEndpointId: string | null
}) {
  if (loading && !overview) {
    return <LoadingState label="Loading monitoring overview..." />
  }

  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Monitoring Overview</h1>
          <p>Live endpoint health, response times, and incidents from persisted checks.</p>
        </div>
        <Button onClick={openCreateModal}>
          <Icon name="plus" size={16} />
          Add endpoint
        </Button>
      </div>

      {error && <ErrorBanner message={error} onRetry={onRetry} />}

      {overview && (
        <>
          <div className="stats-grid">
            <div className="stat card">
              <span className="stat-icon blue">
                <Icon name="api" />
              </span>
              <span className="stat-label">Total Endpoints</span>
              <strong>{overview.counts.total}</strong>
              <small>
                {overview.counts.total === 0
                  ? 'No endpoints configured yet'
                  : `${overview.counts.enabled} active • ${overview.counts.paused} paused`}
              </small>
            </div>

            <div className="stat card">
              <span className="stat-icon green">
                <Icon name="check" />
              </span>
              <span className="stat-label">Operational APIs</span>
              <strong>{overview.counts.operational}</strong>
              <small>
                {overview.counts.total > 0
                  ? `${((overview.counts.operational / overview.counts.total) * 100).toFixed(1)}% of total`
                  : 'Waiting for endpoints'}
              </small>
            </div>

            <div className="stat card">
              <span className="stat-icon red">
                <Icon name="alert" />
              </span>
              <span className="stat-label">Failed APIs</span>
              <strong>{overview.counts.failed}</strong>
              <small className={overview.openIncidentsCount > 0 ? 'bad' : ''}>
                {overview.openIncidentsCount > 0
                  ? `${overview.openIncidentsCount} open incident${overview.openIncidentsCount === 1 ? '' : 's'}`
                  : 'No open incidents'}
              </small>
            </div>

            <div className="stat card">
              <span className="stat-icon violet">
                <Icon name="pulse" />
              </span>
              <span className="stat-label">Avg. Response Time</span>
              <strong>
                {overview.checks.averageResponseTimeMs !== null
                  ? `${overview.checks.averageResponseTimeMs} ms`
                  : '—'}
              </strong>
              <small>
                {overview.checks.totalInRange > 0
                  ? `Across ${overview.checks.totalInRange} check${overview.checks.totalInRange === 1 ? '' : 's'} (${range})`
                  : 'No checks recorded yet'}
              </small>
            </div>
          </div>

          <div className="overview-grid">
            <section className="card health-card">
              <CardTitle title="API health overview" subtitle="Current endpoint status" />
              <Donut counts={overview.counts} />
            </section>
            <section className="card chart-card">
              <CardTitle
                title="Response time analytics"
                subtitle="Average response time across persisted checks"
                action={
                  <select
                    className="select"
                    value={range}
                    onChange={(e) => setRange(e.target.value as OverviewRange)}
                  >
                    <option value="24h">Last 24 hours</option>
                    <option value="7d">Last 7 days</option>
                    <option value="30d">Last 30 days</option>
                  </select>
                }
              />
              <LineChart series={overview.responseTimeSeries} />
            </section>
          </div>

          <div className="lower-grid">
            <section className="card activity-card">
              <CardTitle
                title="Recent API activity"
                subtitle="Latest check status across configured endpoints"
                action={
                  <Link to="/endpoints" className="text-btn">
                    View all <Icon name="arrow" size={14} />
                  </Link>
                }
              />
              {overview.recentEndpoints.length === 0 ? (
                <EmptyState
                  icon="api"
                  title="No endpoints yet"
                  description="Add your first HTTP or HTTPS endpoint to start automated monitoring."
                  action={
                    <Button onClick={openCreateModal}>
                      <Icon name="plus" size={15} />
                      Add endpoint
                    </Button>
                  }
                />
              ) : (
                <EndpointTable
                  rows={overview.recentEndpoints}
                  compact
                  onEdit={onEdit}
                  onToggleEnabled={onToggleEnabled}
                  onDelete={onDelete}
                  busyEndpointId={busyEndpointId}
                />
              )}
            </section>

            <section className="card incidents-card">
              <CardTitle
                title="Recent incidents"
                action={
                  <Link to="/incidents" className="icon-btn" title="View all incidents">
                    <Icon name="arrow" size={15} />
                  </Link>
                }
              />
              {overview.recentIncidents.length === 0 ? (
                <div className="incident-empty">
                  <Icon name="check" size={20} />
                  <p>No incidents recorded.</p>
                  <small>Incidents open automatically after 2 consecutive failed checks.</small>
                </div>
              ) : (
                <div className="incident-list">
                  {overview.recentIncidents.map((inc) => (
                    <div className="incident" key={inc.id}>
                      <span
                        className={`incident-icon ${inc.status === 'open' ? 'red' : 'green'}`}
                      >
                        <Icon name={inc.status === 'open' ? 'alert' : 'check'} size={16} />
                      </span>
                      <div>
                        <b>
                          {inc.endpointName}{' '}
                          {inc.status === 'open' ? 'incident open' : 'recovered'}
                        </b>
                        <p>
                          {inc.status === 'open'
                            ? inc.lastFailureReason
                            : `Downtime: ${formatDuration(inc.durationMs)}`}
                        </p>
                        <small>{formatRelativeTime(inc.resolvedAt ?? inc.openedAt)}</small>
                      </div>
                    </div>
                  ))}
                </div>
              )}
              <Link to="/incidents" className="full-link">
                View incident history
              </Link>
            </section>
          </div>
        </>
      )}
    </>
  )
}

function Endpoints({
  endpoints,
  loading,
  error,
  search,
  setSearch,
  methodFilter,
  setMethodFilter,
  statusFilter,
  setStatusFilter,
  openCreateModal,
  onEdit,
  onToggleEnabled,
  onDelete,
  onInspectChecks,
  onRetry,
  busyEndpointId,
}: {
  endpoints: EndpointItem[]
  loading: boolean
  error: string | null
  search: string
  setSearch: (s: string) => void
  methodFilter: string
  setMethodFilter: (m: string) => void
  statusFilter: string
  setStatusFilter: (s: string) => void
  openCreateModal: () => void
  onEdit: (endpoint: EndpointItem, initialTab?: EndpointModalTab) => void
  onToggleEnabled: (endpoint: EndpointItem) => void
  onDelete: (endpoint: EndpointItem) => void
  onInspectChecks: (endpoint: EndpointItem) => void
  onRetry: () => void
  busyEndpointId: string | null
}) {
  const counts = useMemo(() => {
    let operational = 0
    let degraded = 0
    let failed = 0
    let paused = 0
    for (const ep of endpoints) {
      if (!ep.enabled) {
        paused += 1
        continue
      }
      if (ep.latestCheck.status === 'operational') operational += 1
      else if (ep.latestCheck.status === 'degraded') degraded += 1
      else if (ep.latestCheck.status === 'failed') failed += 1
    }
    return { total: endpoints.length, operational, degraded, failed, paused }
  }, [endpoints])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return endpoints.filter((ep) => {
      const matchesQuery =
        !q || ep.name.toLowerCase().includes(q) || ep.url.toLowerCase().includes(q)
      const matchesMethod = methodFilter === 'ALL' || ep.method === methodFilter
      const matchesStatus =
        statusFilter === 'ALL' ||
        (statusFilter === 'paused'
          ? !ep.enabled
          : ep.enabled && ep.latestCheck.status === statusFilter)
      return matchesQuery && matchesMethod && matchesStatus
    })
  }, [endpoints, search, methodFilter, statusFilter])

  return (
    <>
      <div className="page-heading">
        <div>
          <h1>API Endpoints</h1>
          <p>Create, edit, pause, and inspect monitored HTTP/HTTPS endpoints.</p>
        </div>
        <Button onClick={openCreateModal}>
          <Icon name="plus" size={16} />
          Add endpoint
        </Button>
      </div>

      {error && <ErrorBanner message={error} onRetry={onRetry} />}

      <div className="summary-strip">
        <div>
          <i className="blue" />
          <span>{counts.total} Total endpoints</span>
        </div>
        <div>
          <i className="green" />
          <span>{counts.operational} Operational</span>
        </div>
        <div>
          <i className="amber" />
          <span>{counts.degraded} Degraded</span>
        </div>
        <div>
          <i className="red" />
          <span>{counts.failed} Failed</span>
        </div>
        {counts.paused > 0 && (
          <div>
            <i className="muted-dot" />
            <span>{counts.paused} Paused</span>
          </div>
        )}
      </div>

      <section className="card data-card">
        <div className="toolbar">
          <div className="search-box">
            <Icon name="search" size={16} />
            <input
              placeholder="Search endpoints by name or URL..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="toolbar-right">
            <select
              className="select"
              value={methodFilter}
              onChange={(e) => setMethodFilter(e.target.value)}
            >
              <option value="ALL">All methods</option>
              {HTTP_METHODS.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
            <select
              className="select"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
            >
              <option value="ALL">All statuses</option>
              <option value="operational">Operational</option>
              <option value="degraded">Degraded</option>
              <option value="failed">Failed</option>
              <option value="pending">Pending</option>
              <option value="paused">Paused</option>
            </select>
          </div>
        </div>

        {loading && endpoints.length === 0 ? (
          <LoadingState label="Loading endpoints..." />
        ) : filtered.length === 0 ? (
          <EmptyState
            icon="api"
            title={endpoints.length === 0 ? 'No API endpoints configured' : 'No matching endpoints'}
            description={
              endpoints.length === 0
                ? 'Add an endpoint to begin scheduled background health checks.'
                : 'Try adjusting your search query or status filter.'
            }
            action={
              endpoints.length === 0 ? (
                <Button onClick={openCreateModal}>
                  <Icon name="plus" size={15} />
                  Add endpoint
                </Button>
              ) : undefined
            }
          />
        ) : (
          <EndpointTable
            rows={filtered}
            onEdit={onEdit}
            onToggleEnabled={onToggleEnabled}
            onDelete={onDelete}
            onInspectChecks={onInspectChecks}
            busyEndpointId={busyEndpointId}
          />
        )}

        <div className="table-footer">
          <span>
            Showing {filtered.length} of {endpoints.length} endpoints
          </span>
        </div>
      </section>
    </>
  )
}

function Testing() {
  const [tab, setTab] = useState<'Headers' | 'Body'>('Body')
  const [method, setMethod] = useState<HttpMethod>('GET')
  const [url, setUrl] = useState('')
  const [expectedStatusCode, setExpectedStatusCode] = useState('200')
  const [timeoutMs, setTimeoutMs] = useState('10000')
  const [headers, setHeaders] = useState<EditableHeaderRow[]>([
    {
      name: 'Accept',
      value: 'application/json',
      isSecret: false,
      enabled: true,
      keepExisting: false,
      hasSavedSecret: false,
    },
  ])
  const [requestBody, setRequestBody] = useState<EditableRequestBodyState>(() =>
    createInitialRequestBodyState(null, 'none'),
  )
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<TestConnectionResult | null>(null)

  const activeHeadersCount = getActiveHeadersCount({
    url,
    method,
    headers,
    requestBody,
  })

  const sendTest = async (e: FormEvent) => {
    e.preventDefault()
    setError(null)
    setResult(null)
    if (!url.trim()) {
      setError('Enter an HTTP or HTTPS URL to test.')
      return
    }
    const validationErrors = validateRequestBodyState(requestBody, headers)
    if (validationErrors.length > 0) {
      setError(validationErrors.join(' '))
      return
    }
    setSending(true)
    const legacyFields = toLegacyBodyFields(requestBody)
    try {
      const response = await apiClient.testConnection({
        url: url.trim(),
        method,
        headers: headers
          .filter((h) => h.enabled && h.name.trim().length > 0)
          .map((h) => ({ name: h.name.trim(), value: h.value, isSecret: h.isSecret })),
        body: legacyFields.body,
        bodyFormat: legacyFields.bodyFormat,
        requestBody: toRequestBodyPayload(requestBody),
        expectedStatusCode: Number(expectedStatusCode) || 200,
        timeoutMs: Number(timeoutMs) || 10000,
        responseTimeThresholdMs: 1000,
      })
      setResult(response.result)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to execute test request.')
    } finally {
      setSending(false)
    }
  }

  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Manual API Testing</h1>
          <p>Send a live SSRF-protected one-off check through the backend server.</p>
        </div>
      </div>

      {error && <ErrorBanner message={error} />}

      <form className="request-builder card" onSubmit={sendTest}>
        <div className="request-bar">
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
          />
          <Button type="submit" disabled={sending}>
            <Icon name="play" size={15} />
            {sending ? 'Sending...' : 'Send request'}
          </Button>
        </div>

        <div className="tabs">
          {(['Headers', 'Body'] as const).map((t) => (
            <button
              type="button"
              className={tab === t ? 'active' : ''}
              onClick={() => setTab(t)}
              key={t}
            >
              {t}
              {t === 'Headers' && activeHeadersCount > 0 && <span>{activeHeadersCount}</span>}
            </button>
          ))}
        </div>

        {tab === 'Headers' ? (
          <>
            <div className="key-editor testing-meta-pad">
              <div className="inline-meta-fields">
                <label>
                  Expected status
                  <input
                    type="number"
                    value={expectedStatusCode}
                    onChange={(e) => setExpectedStatusCode(e.target.value)}
                  />
                </label>
                <label>
                  Timeout (ms)
                  <input
                    type="number"
                    value={timeoutMs}
                    onChange={(e) => setTimeoutMs(e.target.value)}
                  />
                </label>
              </div>
            </div>
            <HeadersEditor
              url={url}
              method={method}
              headers={headers}
              requestBody={requestBody}
              onAddHeader={() =>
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
              onUpdateHeader={(idx, patch) =>
                setHeaders((prev) =>
                  prev.map((h, i) => (i === idx ? { ...h, ...patch } : h)),
                )
              }
              onRemoveHeader={(idx) =>
                setHeaders((prev) => {
                  const next = prev.filter((_, i) => i !== idx)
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
              renderCloseIcon={() => <Icon name="close" size={15} />}
              renderPlusIcon={() => <Icon name="plus" size={14} />}
            />
          </>
        ) : (
          <RequestBodyEditor
            method={method}
            value={requestBody}
            headers={headers}
            onChange={setRequestBody}
            renderCloseIcon={() => <Icon name="close" size={15} />}
            renderPlusIcon={() => <Icon name="plus" size={14} />}
          />
        )}
      </form>

      <section className="response card">
        <div className="response-head">
          <div>
            <h3>Check Result</h3>
            {result && (
              <>
                <Status
                  value={
                    result.outcome === 'operational'
                      ? 'Operational'
                      : result.outcome === 'degraded'
                        ? 'Degraded'
                        : 'Failed'
                  }
                  cssKey={result.outcome}
                />
                <span>{result.statusCode !== null ? `HTTP ${result.statusCode}` : 'No HTTP response'}</span>
                <span>{formatResponseTime(result.responseTimeMs)}</span>
                {result.responseSizeBytes !== undefined && (
                  <span>{result.responseSizeBytes} bytes</span>
                )}
              </>
            )}
          </div>
        </div>
        {!result ? (
          <div className="response-empty">
            <span>
              <Icon name="code" size={26} />
            </span>
            <h3>Ready to send</h3>
            <p>Enter a public HTTP/HTTPS URL and send the request to inspect live connectivity.</p>
          </div>
        ) : (
          <div className="test-summary-box">
            <div>
              <span>Checked at</span>
              <b>{formatTimestamp(result.checkedAt)}</b>
            </div>
            <div>
              <span>Outcome</span>
              <b>{result.outcome}</b>
            </div>
            <div>
              <span>Status code</span>
              <b>{result.statusCode ?? '—'}</b>
            </div>
            <div>
              <span>Latency</span>
              <b>{formatResponseTime(result.responseTimeMs)}</b>
            </div>
            {result.error && (
              <div className="wide">
                <span>Error / diagnostic</span>
                <b className="bad">{result.error}</b>
              </div>
            )}
          </div>
        )}
      </section>
    </>
  )
}

function Monitoring({
  endpoints,
  overview,
  loading,
  error,
  onToggleEnabled,
  onEdit,
  onRetry,
  busyEndpointId,
  openCreateModal,
}: {
  endpoints: EndpointItem[]
  overview: OverviewResponse | null
  loading: boolean
  error: string | null
  onToggleEnabled: (endpoint: EndpointItem) => void
  onEdit: (endpoint: EndpointItem) => void
  onRetry: () => void
  busyEndpointId: string | null
  openCreateModal: () => void
}) {
  const activeCount = endpoints.filter((e) => e.enabled).length
  const checksToday = overview?.checks.checksToday ?? 0
  const successRate = overview?.checks.successRatePercent

  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Automated Monitoring</h1>
          <p>Pause, resume, and configure BullMQ background check schedules.</p>
        </div>
        <Button onClick={openCreateModal}>
          <Icon name="plus" size={16} />
          Add endpoint
        </Button>
      </div>

      {error && <ErrorBanner message={error} onRetry={onRetry} />}

      <div className="stats-grid three">
        <div className="stat card horizontal">
          <span className="stat-icon green">
            <Icon name="pulse" />
          </span>
          <div>
            <span className="stat-label">Active monitors</span>
            <strong>{activeCount}</strong>
          </div>
        </div>
        <div className="stat card horizontal">
          <span className="stat-icon blue">
            <Icon name="check" />
          </span>
          <div>
            <span className="stat-label">Checks today (UTC)</span>
            <strong>{checksToday}</strong>
          </div>
        </div>
        <div className="stat card horizontal">
          <span className="stat-icon violet">
            <Icon name="chart" />
          </span>
          <div>
            <span className="stat-label">Success rate (24h)</span>
            <strong>{successRate !== null && successRate !== undefined ? `${successRate}%` : '—'}</strong>
          </div>
        </div>
      </div>

      <section className="card data-card">
        <CardTitle
          title="Endpoint monitors"
          subtitle="Background checks execute on 5, 10, 30, or 60-minute schedules via BullMQ"
        />
        {loading && endpoints.length === 0 ? (
          <LoadingState label="Loading monitors..." />
        ) : endpoints.length === 0 ? (
          <EmptyState
            icon="pulse"
            title="No monitors configured"
            description="Create an endpoint to schedule recurring background health checks."
            action={
              <Button onClick={openCreateModal}>
                <Icon name="plus" size={15} />
                Add endpoint
              </Button>
            }
          />
        ) : (
          <div className="monitor-list">
            {endpoints.map((ep) => {
              const display = getEndpointDisplayStatus(ep)
              const authBadge = getAuthStateDisplay(ep.auth)
              const isBusy = busyEndpointId === ep.id
              return (
                <div className="monitor-row" key={ep.id}>
                  <button
                    type="button"
                    disabled={isBusy}
                    aria-label={ep.enabled ? `Pause ${ep.name}` : `Resume ${ep.name}`}
                    className={`toggle ${ep.enabled ? 'on' : ''}`}
                    onClick={() => onToggleEnabled(ep)}
                  >
                    <span />
                  </button>
                  <div className="monitor-name">
                    <b>{ep.name}</b>
                    <small title={ep.url}>{ep.url}</small>
                  </div>
                  <div>
                    <small>Check interval</small>
                    <b>Every {ep.intervalMinutes} min</b>
                  </div>
                  <div>
                    <small>Last checked</small>
                    <b>{formatRelativeTime(ep.latestCheck.checkedAt)}</b>
                  </div>
                  <div>
                    <small>Success rate</small>
                    <b>
                      {ep.stats?.successRatePercent !== null &&
                      ep.stats?.successRatePercent !== undefined
                        ? `${ep.stats.successRatePercent}%`
                        : '—'}
                    </b>
                  </div>
                  <div>
                    <small>Avg response</small>
                    <b>{formatResponseTime(ep.stats?.avgResponseTimeMs ?? null)}</b>
                  </div>
                  <div className="status-stack">
                    <Status value={ep.enabled ? display.label : 'Paused'} cssKey={display.cssKey} />
                    {authBadge && (
                      <span className={`auth-pill ${authBadge.cssKey}`}>{authBadge.label}</span>
                    )}
                  </div>
                  <button
                    type="button"
                    className="icon-btn"
                    title="Edit monitor settings"
                    onClick={() => onEdit(ep)}
                  >
                    <Icon name="settings" size={16} />
                  </button>
                </div>
              )
            })}
          </div>
        )}
      </section>
    </>
  )
}

function Analytics({
  overview,
  endpoints,
  range,
  setRange,
  loading,
  error,
  onRetry,
}: {
  overview: OverviewResponse | null
  endpoints: EndpointItem[]
  range: '7d' | '30d'
  setRange: (r: '7d' | '30d') => void
  loading: boolean
  error: string | null
  onRetry: () => void
}) {
  if (loading && !overview) {
    return <LoadingState label="Loading analytics..." />
  }

  const totalDist = overview
    ? overview.statusDistribution['2xx'] +
      overview.statusDistribution['3xx'] +
      overview.statusDistribution['4xx'] +
      overview.statusDistribution['5xx'] +
      overview.statusDistribution.networkError
    : 0

  const distPct = (n: number) => (totalDist > 0 ? ((n / totalDist) * 100).toFixed(1) : '0.0')

  const slowest = [...endpoints]
    .filter((e) => (e.stats?.avgResponseTimeMs ?? e.latestCheck.responseTimeMs) !== null)
    .sort(
      (a, b) =>
        (b.stats?.avgResponseTimeMs ?? b.latestCheck.responseTimeMs ?? 0) -
        (a.stats?.avgResponseTimeMs ?? a.latestCheck.responseTimeMs ?? 0),
    )
    .slice(0, 5)

  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Performance Analytics</h1>
          <p>Persisted reliability and latency trends across your monitored endpoints.</p>
        </div>
        <select
          className="select large"
          value={range}
          onChange={(e) => setRange(e.target.value as '7d' | '30d')}
        >
          <option value="7d">Last 7 days</option>
          <option value="30d">Last 30 days</option>
        </select>
      </div>

      {error && <ErrorBanner message={error} onRetry={onRetry} />}

      {overview && (
        <>
          <div className="stats-grid">
            <div className="stat card">
              <span className="stat-label">Success rate</span>
              <strong>
                {overview.checks.successRatePercent !== null
                  ? `${overview.checks.successRatePercent}%`
                  : '—'}
              </strong>
              <small>Over selected period</small>
            </div>
            <div className="stat card">
              <span className="stat-label">P95 response time</span>
              <strong>
                {overview.checks.p95ResponseTimeMs !== null
                  ? `${overview.checks.p95ResponseTimeMs} ms`
                  : '—'}
              </strong>
              <small>95th percentile latency</small>
            </div>
            <div className="stat card">
              <span className="stat-label">Total checks</span>
              <strong>{overview.checks.totalInRange}</strong>
              <small>Recorded in database</small>
            </div>
            <div className="stat card">
              <span className="stat-label">Failed checks</span>
              <strong>{overview.checks.failedInRange}</strong>
              <small className={overview.checks.failedInRange > 0 ? 'bad' : ''}>
                {overview.checks.totalInRange > 0
                  ? `${((overview.checks.failedInRange / overview.checks.totalInRange) * 100).toFixed(2)}% error rate`
                  : 'No checks yet'}
              </small>
            </div>
          </div>

          <section className="card big-chart">
            <CardTitle
              title="Response time over time"
              subtitle="Average and P95 latency from persisted checks"
              action={
                <div className="chart-legend">
                  <span>
                    <i className="blue" />
                    Average
                  </span>
                  <span>
                    <i className="violet" />
                    P95
                  </span>
                </div>
              }
            />
            <LineChart series={overview.responseTimeSeries} tall showP95 />
          </section>

          <div className="analytics-bottom">
            <section className="card">
              <CardTitle title="Status code distribution" />
              {totalDist === 0 ? (
                <EmptyState
                  icon="chart"
                  title="No check data yet"
                  description="Status code breakdown will appear after background checks run."
                />
              ) : (
                <div className="bar-list">
                  {[
                    ['2xx Success', distPct(overview.statusDistribution['2xx'])],
                    ['3xx Redirect', distPct(overview.statusDistribution['3xx'])],
                    ['4xx Client error', distPct(overview.statusDistribution['4xx'])],
                    [
                      '5xx / Network',
                      distPct(
                        overview.statusDistribution['5xx'] +
                          overview.statusDistribution.networkError,
                      ),
                    ],
                  ].map(([label, pct], i) => (
                    <div key={label}>
                      <span>{label}</span>
                      <div>
                        <i style={{ width: `${pct}%` }} className={`bar-${i}`} />
                      </div>
                      <b>{pct}%</b>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="card">
              <CardTitle title="Slowest endpoints" />
              {slowest.length === 0 ? (
                <EmptyState
                  icon="pulse"
                  title="No latency measurements yet"
                  description="Average response times will appear once endpoints have been checked."
                />
              ) : (
                slowest.map((ep) => (
                  <div className="slow-row" key={ep.id}>
                    <span>
                      <b>{ep.name}</b>
                      <small>{ep.url}</small>
                    </span>
                    <strong>
                      {formatResponseTime(
                        ep.stats?.avgResponseTimeMs ?? ep.latestCheck.responseTimeMs,
                      )}
                    </strong>
                  </div>
                ))
              )}
            </section>
          </div>
        </>
      )}
    </>
  )
}

function Incidents({
  incidents,
  loading,
  error,
  statusFilter,
  setStatusFilter,
  aiStatus,
  onRetry,
}: {
  incidents: IncidentItem[]
  loading: boolean
  error: string | null
  statusFilter: 'all' | 'open' | 'resolved'
  setStatusFilter: (s: 'all' | 'open' | 'resolved') => void
  aiStatus: AiStatusItem | null
  onRetry: () => void
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null)

  const selected = useMemo(() => {
    if (incidents.length === 0) return null
    return incidents.find((i) => i.id === selectedId) ?? incidents[0]
  }, [incidents, selectedId])

  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Incidents</h1>
          <p>Incidents open after 2 consecutive failed checks and resolve upon recovery.</p>
        </div>
        <select
          className="select"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as 'all' | 'open' | 'resolved')}
        >
          <option value="all">All incidents</option>
          <option value="open">Open</option>
          <option value="resolved">Resolved</option>
        </select>
      </div>

      {error && <ErrorBanner message={error} onRetry={onRetry} />}

      {loading && incidents.length === 0 ? (
        <LoadingState label="Loading incident history..." />
      ) : incidents.length === 0 ? (
        <section className="card">
          <EmptyState
            icon="check"
            title="No incidents recorded"
            description="When an endpoint fails two consecutive scheduled checks, an incident will appear here."
          />
        </section>
      ) : (
        <div className="incident-layout">
          <section className="card incident-index">
            <CardTitle
              title="Incident history"
              subtitle={`${incidents.length} incident${incidents.length === 1 ? '' : 's'} shown`}
            />
            {incidents.map((inc) => (
              <button
                type="button"
                className={selected?.id === inc.id ? 'active' : ''}
                key={inc.id}
                onClick={() => setSelectedId(inc.id)}
              >
                <span className={`incident-icon ${inc.status === 'open' ? 'red' : 'green'}`}>
                  <Icon name={inc.status === 'open' ? 'alert' : 'check'} size={16} />
                </span>
                <div>
                  <b>{inc.endpointName}</b>
                  <p>{inc.lastFailureReason}</p>
                  <small>
                    {inc.category === 'auth' ? 'Auth / Token • ' : 'Availability • '}
                    {formatRelativeTime(inc.openedAt)}
                  </small>
                </div>
                <Status
                  value={inc.status === 'open' ? 'Open' : 'Resolved'}
                  cssKey={inc.status === 'open' ? 'open' : 'operational'}
                />
              </button>
            ))}
          </section>

          {selected && (
            <section className="card incident-detail">
              <div className="incident-detail-head">
                <div>
                  <div className="status-inline-group">
                    <Status
                      value={selected.status === 'open' ? 'Open' : 'Resolved'}
                      cssKey={selected.status === 'open' ? 'open' : 'operational'}
                    />
                    <span
                      className={`auth-pill ${selected.category === 'auth' ? 'reauth' : 'static'}`}
                    >
                      {selected.category === 'auth'
                        ? 'Authentication / Configuration'
                        : 'Endpoint Availability'}
                    </span>
                  </div>
                  <h2>{selected.endpointName}</h2>
                  <p>{selected.endpointUrl}</p>
                </div>
              </div>
              <div className="incident-metrics">
                <div>
                  <span>Opened at</span>
                  <b>{formatTimestamp(selected.openedAt)}</b>
                </div>
                <div>
                  <span>Duration</span>
                  <b>{formatDuration(selected.durationMs)}</b>
                </div>
                <div>
                  <span>Failed checks</span>
                  <b>{selected.failedChecksCount}</b>
                </div>
                <div>
                  <span>Resolved at</span>
                  <b>{selected.resolvedAt ? formatTimestamp(selected.resolvedAt) : 'Ongoing'}</b>
                </div>
              </div>
              <div className="ai-panel">
                <div className="ai-title">
                  <span>
                    <Icon name="alert" />
                  </span>
                  <div>
                    <h3>Failure diagnostic</h3>
                    <p>Confirmed telemetry recorded directly by the monitoring worker</p>
                  </div>
                </div>
                <p className="ai-summary">{selected.lastFailureReason}</p>
              </div>
              <FailureAnalysisPanel
                targetType="incident"
                targetId={selected.id}
                aiStatus={aiStatus}
                hasFailureEvidence
              />
            </section>
          )}
        </div>
      )}
    </>
  )
}

function SettingsPage({
  user,
  workspace,
  workspaces,
  aiStatus,
  onAiStatusChanged,
  onSwitchWorkspace,
  onLogout,
  onProfileUpdated,
  onWorkspaceRenamed,
  onDefaultWorkspaceChanged,
}: {
  user: UserItem
  workspace: WorkspaceItem
  workspaces: WorkspaceItem[]
  aiStatus: AiStatusItem | null
  onAiStatusChanged: () => void
  onSwitchWorkspace: () => void
  onLogout: () => void
  onProfileUpdated: (user: UserItem) => void
  onWorkspaceRenamed: (workspace: WorkspaceItem) => void
  onDefaultWorkspaceChanged: (workspaceId: string | null) => void
}) {
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Settings</h1>
          <p>Manage your profile, workspace, and account session.</p>
        </div>
      </div>
      <div className="settings-layout">
        <ProfileSettingsCard user={user} onUpdated={onProfileUpdated} />
        <WorkspacePreferencesCard
          user={user}
          workspace={workspace}
          workspaces={workspaces}
          onWorkspaceRenamed={onWorkspaceRenamed}
          onDefaultWorkspaceChanged={onDefaultWorkspaceChanged}
          aiStatus={aiStatus}
          onAiStatusChanged={onAiStatusChanged}
        />

        <section className="card settings-card">
          <CardTitle
            title="Workspace & Session"
            subtitle="Your sign-in session is secured with an HttpOnly server cookie."
          />
          <div className="account-settings-summary">
            <div>
              <span>Active workspace</span>
              <b>
                {workspace.name} • {workspace.type === 'personal' ? 'Personal' : 'Shared'} (
                {workspace.role})
              </b>
            </div>
            <div>
              <span>Signed-in account</span>
              <b>{user.email}</b>
            </div>
          </div>
          <div className="settings-action-row">
            <Button variant="secondary" onClick={onSwitchWorkspace}>
              Switch workspace
            </Button>
            <Button variant="danger" onClick={onLogout}>
              Sign out
            </Button>
          </div>
        </section>

        <section className="card settings-card">
          <CardTitle
            title="Notifications & Billing"
            subtitle="Planned for post-MVP phases."
          />
          <EmptyState
            icon="settings"
            title="Not yet available"
            description="Email/Slack alerting and billing plans are not implemented in this MVP."
          />
        </section>
      </div>
    </>
  )
}

function readInviteTokenFromSearch(search: string): string | null {
  try {
    const token = new URLSearchParams(search).get('invite')
    return token && token.trim() ? token.trim() : null
  } catch {
    return null
  }
}

function stripInviteParam(search: string): string {
  try {
    const params = new URLSearchParams(search)
    if (!params.has('invite')) return search
    params.delete('invite')
    const next = params.toString()
    return next ? `?${next}` : ''
  } catch {
    return search
  }
}

function RedirectToOverview() {
  const location = useLocation()
  return <Navigate to={{ pathname: DEFAULT_ROUTE, search: location.search }} replace />
}

interface AppLayoutProps {
  currentUser: UserItem
  workspaces: WorkspaceItem[]
  activeWorkspace: WorkspaceItem
  pendingInvitations: InvitationItem[]
  inviteToken: string | null
  openIncidentsCount: number
  title: string
  collapsed: boolean
  setCollapsed: (collapsed: boolean) => void
  mobileOpen: boolean
  setMobileOpen: (open: boolean) => void
  workspaceMenuOpen: boolean
  setWorkspaceMenuOpen: (open: boolean | ((prev: boolean) => boolean)) => void
  endpointSearch: string
  onEndpointSearchChange: (value: string) => void
  onSelectWorkspace: (workspace: WorkspaceItem) => Promise<void>
  onOpenWorkspaceChooser: () => Promise<void>
  onLogout: () => Promise<void>
  modalEndpoint: EndpointItem | null | undefined
  modalInitialTab: EndpointModalTab
  closeModal: () => void
  onModalSaved: (saved: EndpointItem, isEdit: boolean) => void
  checksModalEndpoint: EndpointItem | null
  closeChecksModal: () => void
  checksLoading: boolean
  checksError: string | null
  checksList: CheckResultItem[]
  aiStatus: AiStatusItem | null
  pendingEndpointDelete: EndpointItem | null
  cancelDeleteEndpoint: () => void
  confirmDeleteEndpoint: () => Promise<void>
  busyEndpointId: string | null
  toast: string
}

function AppLayout({
  currentUser,
  workspaces,
  activeWorkspace,
  pendingInvitations,
  inviteToken,
  openIncidentsCount,
  title,
  collapsed,
  setCollapsed,
  mobileOpen,
  setMobileOpen,
  workspaceMenuOpen,
  setWorkspaceMenuOpen,
  endpointSearch,
  onEndpointSearchChange,
  onSelectWorkspace,
  onOpenWorkspaceChooser,
  onLogout,
  modalEndpoint,
  modalInitialTab,
  closeModal,
  onModalSaved,
  checksModalEndpoint,
  closeChecksModal,
  checksLoading,
  checksError,
  checksList,
  aiStatus,
  pendingEndpointDelete,
  cancelDeleteEndpoint,
  confirmDeleteEndpoint,
  busyEndpointId,
  toast,
}: AppLayoutProps) {
  const workspaceInitials =
    activeWorkspace.name
      .split(/\s+/)
      .map((part) => part[0] ?? '')
      .join('')
      .slice(0, 2)
      .toUpperCase() || 'WS'

  const userInitials =
    currentUser.name
      .split(/\s+/)
      .map((part) => part[0] ?? '')
      .join('')
      .slice(0, 2)
      .toUpperCase() || 'U'

  const handleNavClick = () => {
    setMobileOpen(false)
    setWorkspaceMenuOpen(false)
  }

  return (
    <div className="app">
      <aside className={`sidebar ${collapsed ? 'collapsed' : ''} ${mobileOpen ? 'mobile-open' : ''}`}>
        <div className="sidebar-top">
          <Logo compact={collapsed} />
          <button
            type="button"
            className="collapse"
            aria-label="Toggle sidebar"
            onClick={() => setCollapsed(!collapsed)}
          >
            <Icon name="chevron" size={16} />
          </button>
        </div>

        <div className="workspace-switcher">
          <button
            type="button"
            className="workspace workspace-btn"
            aria-label="Switch workspace"
            aria-expanded={workspaceMenuOpen}
            onClick={() => setWorkspaceMenuOpen((prev) => !prev)}
          >
            <span>{workspaceInitials}</span>
            {!collapsed && (
              <div>
                <small>
                  {activeWorkspace.type === 'personal' ? 'PERSONAL' : 'SHARED'} •{' '}
                  {activeWorkspace.role.toUpperCase()}
                </small>
                <b title={activeWorkspace.name}>{activeWorkspace.name}</b>
              </div>
            )}
            {!collapsed && <Icon name="chevron" size={14} />}
          </button>

          {workspaceMenuOpen && (
            <div className="workspace-menu card" role="menu">
              <div className="workspace-menu-label">Switch workspace</div>
              {workspaces.map((ws) => (
                <button
                  type="button"
                  key={ws.id}
                  className={`workspace-menu-item ${ws.id === activeWorkspace.id ? 'active' : ''}`}
                  onClick={() => void onSelectWorkspace(ws)}
                >
                  <div>
                    <b>{ws.name}</b>
                    <small>
                      {ws.type === 'personal' ? 'Personal' : 'Shared'} • {ws.role}
                    </small>
                  </div>
                  {ws.id === activeWorkspace.id && <Icon name="check" size={14} />}
                </button>
              ))}
              <hr />
              <button
                type="button"
                className="workspace-menu-item"
                onClick={() => void onOpenWorkspaceChooser()}
              >
                <div>
                  <b>All workspaces & invitations</b>
                  {pendingInvitations.length > 0 && (
                    <small>{pendingInvitations.length} pending invite(s)</small>
                  )}
                </div>
                <Icon name="arrow" size={14} />
              </button>
            </div>
          )}
        </div>

        {!collapsed && <span className="nav-label">MONITORING</span>}
        <nav>
          {nav.slice(0, 6).map((x) => (
            <NavLink
              key={x.page}
              to={x.path}
              className={({ isActive }) => (isActive ? 'active' : '')}
              onClick={handleNavClick}
            >
              <Icon name={x.icon} />
              {!collapsed && <span>{x.label}</span>}
              {x.page === 'incidents' && !collapsed && openIncidentsCount > 0 && (
                <i className="badge">{openIncidentsCount}</i>
              )}
            </NavLink>
          ))}
        </nav>

        {!collapsed && <span className="nav-label">MANAGE</span>}
        <nav>
          {nav.slice(6).map((x) => (
            <NavLink
              key={x.page}
              to={x.path}
              className={({ isActive }) => (isActive ? 'active' : '')}
              onClick={handleNavClick}
            >
              <Icon name={x.icon} />
              {!collapsed && <span>{x.label}</span>}
            </NavLink>
          ))}
        </nav>

        <div className="sidebar-footer">
          <div className="user">
            <span>{userInitials}</span>
            {!collapsed && (
              <div>
                <b title={currentUser.name}>{currentUser.name}</b>
                <small title={currentUser.email}>{currentUser.email}</small>
              </div>
            )}
            {!collapsed && (
              <button
                type="button"
                className="signout-mini"
                title="Sign out"
                onClick={() => void onLogout()}
              >
                Sign out
              </button>
            )}
          </div>
        </div>
      </aside>

      <div className="main-shell">
        <header className="topbar">
          <button
            type="button"
            className="mobile-menu"
            aria-label="Open menu"
            onClick={() => setMobileOpen(!mobileOpen)}
          >
            <Icon name="menu" />
          </button>
          <div className="breadcrumb">
            <span>{activeWorkspace.name}</span>
            <Icon name="chevron" size={13} />
            <b>{title}</b>
          </div>
          <div className="header-actions">
            {pendingInvitations.length > 0 && (
              <button
                type="button"
                className="btn secondary pending-invite-pill"
                onClick={() => void onOpenWorkspaceChooser()}
              >
                {pendingInvitations.length} pending invite
                {pendingInvitations.length === 1 ? '' : 's'}
              </button>
            )}
            <div className="header-search">
              <Icon name="search" size={16} />
              <input
                placeholder="Filter endpoints..."
                value={endpointSearch}
                onChange={(e) => onEndpointSearchChange(e.target.value)}
              />
            </div>
            <Link
              to="/incidents"
              className="icon-btn notification"
              title="View incidents"
              onClick={handleNavClick}
            >
              <Icon name="bell" />
              {openIncidentsCount > 0 && <i />}
            </Link>
          </div>
        </header>

        <main className="content">
          {inviteToken && (
            <div className="auth-banner card">
              <div>
                <b>Workspace invitation link detected</b>
                <p>Open the workspace chooser to review and respond to this invitation.</p>
              </div>
              <div className="auth-banner-actions">
                <Button onClick={() => void onOpenWorkspaceChooser()}>Review invitation</Button>
              </div>
            </div>
          )}

          <Outlet />
        </main>
      </div>

      {modalEndpoint !== undefined && (
        <EndpointModal
          endpoint={modalEndpoint}
          initialTab={modalInitialTab}
          close={closeModal}
          onSaved={onModalSaved}
          renderCloseIcon={() => <Icon name="close" size={16} />}
          renderPlusIcon={() => <Icon name="plus" size={14} />}
          renderZapIcon={() => <Icon name="zap" size={15} />}
        />
      )}

      {checksModalEndpoint && (
        <div className="modal-backdrop" onMouseDown={closeChecksModal}>
          <div className="modal checks-modal" onMouseDown={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <div>
                <h2>Check history • {checksModalEndpoint.name}</h2>
                <p>{checksModalEndpoint.url}</p>
              </div>
              <button type="button" className="icon-btn" onClick={closeChecksModal}>
                <Icon name="close" />
              </button>
            </div>
            <div className="checks-history-body">
              {checksLoading ? (
                <LoadingState label="Loading check history..." />
              ) : checksError ? (
                <ErrorBanner message={checksError} />
              ) : checksList.length === 0 ? (
                <EmptyState
                  icon="clock"
                  title="No checks recorded yet"
                  description="Wait for the next scheduled check or use Test connection."
                />
              ) : (
                <div className="table-wrap">
                  <table className="compact-table">
                    <thead>
                      <tr>
                        <th>Time</th>
                        <th>Outcome</th>
                        <th>HTTP</th>
                        <th>Latency</th>
                        <th>Error</th>
                      </tr>
                    </thead>
                    <tbody>
                      {checksList.map((c) => (
                        <tr key={c.id}>
                          <td className="muted">{formatTimestamp(c.checkedAt)}</td>
                          <td>
                            <div className="status-stack">
                              <Status
                                value={
                                  c.outcome === 'failed' && c.errorCategory === 'auth'
                                    ? 'Auth Error'
                                    : c.outcome === 'failed' && c.errorCategory === 'config'
                                      ? 'Config Error'
                                      : c.outcome
                                }
                                cssKey={
                                  c.outcome === 'failed' &&
                                  (c.errorCategory === 'auth' || c.errorCategory === 'config')
                                    ? 'auth-error'
                                    : c.outcome
                                }
                              />
                            </div>
                          </td>
                          <td>{c.statusCode ?? '—'}</td>
                          <td>{formatResponseTime(c.responseTimeMs)}</td>
                          <td className="bad">{c.error ?? '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {(checksModalEndpoint.latestCheck.status === 'failed' ||
                checksList.some((c) => c.outcome === 'failed')) && (
                <FailureAnalysisPanel
                  targetType="endpoint"
                  targetId={checksModalEndpoint.id}
                  aiStatus={aiStatus}
                  hasFailureEvidence={
                    checksModalEndpoint.latestCheck.status === 'failed' ||
                    checksList.some((c) => c.outcome === 'failed')
                  }
                  compact
                />
              )}
            </div>
          </div>
        </div>
      )}

      {pendingEndpointDelete && (
        <ConfirmDialog
          title="Delete API endpoint?"
          description={`Delete "${pendingEndpointDelete.name}"? This will stop future checks and remove its check history and incidents.`}
          confirmLabel="Delete endpoint"
          busyLabel="Deleting..."
          isBusy={busyEndpointId === pendingEndpointDelete.id}
          onCancel={cancelDeleteEndpoint}
          onConfirm={() => void confirmDeleteEndpoint()}
        />
      )}

      {toast && (
        <div className="toast">
          <span>
            <Icon name="check" size={15} />
          </span>
          {toast}
        </div>
      )}

      {mobileOpen && <div className="mobile-shade" onClick={() => setMobileOpen(false)} />}
    </div>
  )
}

export default function App() {
  const location = useLocation()
  const navigate = useNavigate()

  const [authLoading, setAuthLoading] = useState(true)
  const [sessionRestoreError, setSessionRestoreError] = useState<string | null>(null)
  const [sessionNotice, setSessionNotice] = useState<string | null>(null)
  const [currentUser, setCurrentUser] = useState<UserItem | null>(null)
  const [workspaces, setWorkspaces] = useState<WorkspaceItem[]>([])
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string | null>(null)
  const [pendingInvitations, setPendingInvitations] = useState<InvitationItem[]>([])
  const [inviteToken, setInviteToken] = useState<string | null>(() =>
    readInviteTokenFromSearch(location.search),
  )
  const [workspaceMenuOpen, setWorkspaceMenuOpen] = useState(false)

  const [collapsed, setCollapsed] = useState(false)
  const [mobileOpen, setMobileOpen] = useState(false)
  const [modalEndpoint, setModalEndpoint] = useState<EndpointItem | null | undefined>(undefined)
  const [modalInitialTab, setModalInitialTab] = useState<EndpointModalTab>('Configuration')
  const [checksModalEndpoint, setChecksModalEndpoint] = useState<EndpointItem | null>(null)
  const [checksList, setChecksList] = useState<CheckResultItem[]>([])
  const [checksLoading, setChecksLoading] = useState(false)
  const [checksError, setChecksError] = useState<string | null>(null)

  const [overviewRange, setOverviewRange] = useState<OverviewRange>('24h')
  const [analyticsRange, setAnalyticsRange] = useState<'7d' | '30d'>('7d')
  const [overview, setOverview] = useState<OverviewResponse | null>(null)
  const [analyticsData, setAnalyticsData] = useState<OverviewResponse | null>(null)
  const [endpoints, setEndpoints] = useState<EndpointItem[]>([])
  const [incidents, setIncidents] = useState<IncidentItem[]>([])
  const [incidentFilter, setIncidentFilter] = useState<'all' | 'open' | 'resolved'>('all')

  const [endpointSearch, setEndpointSearch] = useState('')
  const [methodFilter, setMethodFilter] = useState('ALL')
  const [statusFilter, setStatusFilter] = useState('ALL')

  const [loadingOverview, setLoadingOverview] = useState(false)
  const [loadingEndpoints, setLoadingEndpoints] = useState(false)
  const [loadingIncidents, setLoadingIncidents] = useState(false)
  const [loadingAnalytics, setLoadingAnalytics] = useState(false)

  const [overviewError, setOverviewError] = useState<string | null>(null)
  const [endpointsError, setEndpointsError] = useState<string | null>(null)
  const [incidentsError, setIncidentsError] = useState<string | null>(null)
  const [analyticsError, setAnalyticsError] = useState<string | null>(null)

  const [busyEndpointId, setBusyEndpointId] = useState<string | null>(null)
  const [pendingEndpointDelete, setPendingEndpointDelete] = useState<EndpointItem | null>(null)
  const [aiStatus, setAiStatus] = useState<AiStatusItem | null>(null)
  const [toast, setToast] = useState('')

  const activeWorkspace = useMemo(
    () => workspaces.find((ws) => ws.id === activeWorkspaceId) ?? null,
    [workspaces, activeWorkspaceId],
  )

  const currentNavItem = useMemo(() => findNavItem(location.pathname), [location.pathname])
  const page: Page = currentNavItem?.page ?? 'overview'
  const title = currentNavItem?.label || ''

  useEffect(() => {
    const tokenFromSearch = readInviteTokenFromSearch(location.search)
    if (tokenFromSearch && tokenFromSearch !== inviteToken) {
      setInviteToken(tokenFromSearch)
    }
  }, [location.search, inviteToken])

  const handleClearInviteToken = useCallback(() => {
    setInviteToken(null)
    const nextSearch = stripInviteParam(location.search)
    if (nextSearch !== location.search) {
      navigate({ pathname: location.pathname, search: nextSearch }, { replace: true })
    }
  }, [location.pathname, location.search, navigate])

  const notify = (message: string) => {
    setToast(message)
    setTimeout(() => setToast(''), 2800)
  }

  const resetWorkspaceData = useCallback(() => {
    setOverview(null)
    setAnalyticsData(null)
    setEndpoints([])
    setIncidents([])
    setOverviewError(null)
    setEndpointsError(null)
    setIncidentsError(null)
    setAnalyticsError(null)
    setModalEndpoint(undefined)
    setChecksModalEndpoint(null)
    setChecksList([])
    setChecksError(null)
    setAiStatus(null)
  }, [])

  const applySession = useCallback((session: AuthSessionPayload) => {
    setCurrentUser(session.user)
    setWorkspaces(session.workspaces)
    setPendingInvitations(session.pendingInvitations)
    setActiveWorkspaceId(session.activeWorkspaceId)
    setClientWorkspaceId(session.activeWorkspaceId)
    setSessionNotice(null)
    setSessionRestoreError(null)
  }, [])

  const clearSession = useCallback(
    (notice?: string) => {
      setCurrentUser(null)
      setWorkspaces([])
      setPendingInvitations([])
      setActiveWorkspaceId(null)
      setClientWorkspaceId(null)
      setWorkspaceMenuOpen(false)
      resetWorkspaceData()
      setSessionNotice(notice ?? null)
    },
    [resetWorkspaceData],
  )

  const restoreSession = useCallback(async () => {
    setAuthLoading(true)
    setSessionRestoreError(null)
    try {
      const session = await apiClient.getSession()
      applySession(session)
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        clearSession()
      } else {
        setSessionRestoreError(
          err instanceof Error ? err.message : 'Unable to connect to API Sentinel.',
        )
      }
    } finally {
      setAuthLoading(false)
    }
  }, [applySession, clearSession])

  useEffect(() => {
    void restoreSession()
  }, [restoreSession])

  const refreshSession = useCallback(async () => {
    try {
      const session = await apiClient.getSession()
      applySession(session)
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        clearSession('Your session has expired. Please sign in again.')
      }
    }
  }, [applySession, clearSession])

  const formatError = useCallback(
    (err: unknown): string => {
      if (err instanceof ApiError) {
        if (err.status === 401) {
          clearSession('Your session has expired. Please sign in again.')
        } else if (
          err.status === 403 &&
          (err.code === 'WORKSPACE_ACCESS_DENIED' || err.code === 'WORKSPACE_REQUIRED')
        ) {
          setActiveWorkspaceId(null)
          setClientWorkspaceId(null)
          resetWorkspaceData()
          void refreshSession()
        }
        return err.message
      }
      return err instanceof Error ? err.message : 'Unexpected error'
    },
    [clearSession, refreshSession, resetWorkspaceData],
  )

  const loadOverview = useCallback(async () => {
    if (!currentUser || !activeWorkspaceId) return
    setLoadingOverview(true)
    setOverviewError(null)
    try {
      const data = await apiClient.getOverview(overviewRange)
      setOverview(data)
    } catch (err) {
      setOverviewError(formatError(err))
    } finally {
      setLoadingOverview(false)
    }
  }, [currentUser, activeWorkspaceId, overviewRange, formatError])

  const loadEndpoints = useCallback(async () => {
    if (!currentUser || !activeWorkspaceId) return
    setLoadingEndpoints(true)
    setEndpointsError(null)
    try {
      const data = await apiClient.listEndpoints()
      setEndpoints(data.endpoints)
    } catch (err) {
      setEndpointsError(formatError(err))
    } finally {
      setLoadingEndpoints(false)
    }
  }, [currentUser, activeWorkspaceId, formatError])

  const loadIncidents = useCallback(async () => {
    if (!currentUser || !activeWorkspaceId) return
    setLoadingIncidents(true)
    setIncidentsError(null)
    try {
      const data = await apiClient.listIncidents({ status: incidentFilter })
      setIncidents(data.incidents)
    } catch (err) {
      setIncidentsError(formatError(err))
    } finally {
      setLoadingIncidents(false)
    }
  }, [currentUser, activeWorkspaceId, incidentFilter, formatError])

  const loadAiStatus = useCallback(async () => {
    if (!currentUser || !activeWorkspaceId) return
    try {
      const res = await apiClient.getAiStatus()
      setAiStatus(res.status)
    } catch {
      // Optional feature; ignore status lookup errors so monitoring UI remains unaffected.
    }
  }, [currentUser, activeWorkspaceId])

  const loadAnalytics = useCallback(async () => {
    if (!currentUser || !activeWorkspaceId) return
    setLoadingAnalytics(true)
    setAnalyticsError(null)
    try {
      const data = await apiClient.getOverview(analyticsRange)
      setAnalyticsData(data)
    } catch (err) {
      setAnalyticsError(formatError(err))
    } finally {
      setLoadingAnalytics(false)
    }
  }, [currentUser, activeWorkspaceId, analyticsRange, formatError])

  const refreshAll = useCallback(() => {
    if (!currentUser || !activeWorkspaceId) return
    void loadOverview()
    void loadEndpoints()
    if (page === 'incidents') void loadIncidents()
    if (page === 'analytics') void loadAnalytics()
  }, [currentUser, activeWorkspaceId, loadOverview, loadEndpoints, loadIncidents, loadAnalytics, page])

  useEffect(() => {
    if (!currentUser || !activeWorkspaceId) return
    void loadOverview()
    void loadEndpoints()
    void loadAiStatus()
  }, [currentUser, activeWorkspaceId, loadOverview, loadEndpoints, loadAiStatus])

  useEffect(() => {
    if (!currentUser || !activeWorkspaceId) return
    if (page === 'incidents') {
      void loadIncidents()
    } else if (page === 'analytics') {
      void loadAnalytics()
    }
  }, [currentUser, activeWorkspaceId, page, loadIncidents, loadAnalytics])

  // Periodic refresh so background worker check results appear live
  useEffect(() => {
    if (!currentUser || !activeWorkspaceId) return
    const timer = window.setInterval(() => {
      void loadOverview()
      void loadEndpoints()
      if (page === 'incidents') void loadIncidents()
    }, 30000)
    return () => window.clearInterval(timer)
  }, [currentUser, activeWorkspaceId, loadOverview, loadEndpoints, loadIncidents, page])

  const handleSelectWorkspace = async (workspace: WorkspaceItem) => {
    const wasWorkspaceActive = Boolean(activeWorkspaceId)
    const res = await apiClient.selectWorkspace(workspace.id)
    resetWorkspaceData()
    setClientWorkspaceId(res.activeWorkspaceId)
    setActiveWorkspaceId(res.activeWorkspaceId)
    setWorkspaceMenuOpen(false)
    if (wasWorkspaceActive || !findNavItem(location.pathname)) {
      navigate({ pathname: DEFAULT_ROUTE, search: location.search })
    }
    await refreshSession()
  }

  const handleOpenWorkspaceChooser = async () => {
    setWorkspaceMenuOpen(false)
    try {
      await apiClient.deselectWorkspace()
    } catch {
      // Clear locally even if request fails
    }
    setActiveWorkspaceId(null)
    setClientWorkspaceId(null)
    resetWorkspaceData()
    navigate({ pathname: DEFAULT_ROUTE, search: location.search })
    await refreshSession()
  }

  const handleLogout = async () => {
    try {
      await apiClient.logout()
    } catch {
      // Clear local session state regardless
    }
    clearSession()
    navigate({ pathname: DEFAULT_ROUTE, search: location.search }, { replace: true })
  }

  const handleToggleEnabled = async (endpoint: EndpointItem) => {
    setBusyEndpointId(endpoint.id)
    try {
      if (endpoint.enabled) {
        await apiClient.pauseEndpoint(endpoint.id)
        notify(`Paused monitoring for ${endpoint.name}`)
      } else {
        await apiClient.resumeEndpoint(endpoint.id)
        notify(`Resumed monitoring for ${endpoint.name}`)
      }
      refreshAll()
    } catch (err) {
      const msg = formatError(err)
      setEndpointsError(msg)
      setOverviewError(msg)
    } finally {
      setBusyEndpointId(null)
    }
  }

  const handleDeleteEndpoint = (endpoint: EndpointItem) => {
    setPendingEndpointDelete(endpoint)
  }

  const handleConfirmDeleteEndpoint = async () => {
    if (!pendingEndpointDelete) return
    const endpoint = pendingEndpointDelete
    setBusyEndpointId(endpoint.id)
    try {
      await apiClient.deleteEndpoint(endpoint.id)
      setPendingEndpointDelete(null)
      notify(`Deleted ${endpoint.name}`)
      refreshAll()
    } catch (err) {
      setPendingEndpointDelete(null)
      const msg = formatError(err)
      setEndpointsError(msg)
      setOverviewError(msg)
    } finally {
      setBusyEndpointId(null)
    }
  }

  const handleInspectChecks = async (endpoint: EndpointItem) => {
    setChecksModalEndpoint(endpoint)
    setChecksLoading(true)
    setChecksError(null)
    try {
      const res = await apiClient.getEndpointChecks(endpoint.id, 25)
      setChecksList(res.checks)
    } catch (err) {
      setChecksError(formatError(err))
    } finally {
      setChecksLoading(false)
    }
  }

  const handleEndpointSearchChange = (value: string) => {
    setEndpointSearch(value)
    if (page !== 'endpoints' && value.trim()) {
      navigate('/endpoints')
    }
  }

  if (authLoading) {
    return (
      <div className="auth-screen session-loading-screen">
        <LoadingState label="Restoring session..." />
      </div>
    )
  }

  if (sessionRestoreError && !currentUser) {
    return (
      <div className="auth-screen session-loading-screen">
        <div className="card auth-form">
          <Logo />
          <h1>Connection error</h1>
          <p>{sessionRestoreError}</p>
          <Button onClick={() => void restoreSession()}>Retry</Button>
        </div>
      </div>
    )
  }

  if (!currentUser) {
    return (
      <AuthScreen
        onAuthenticated={applySession}
        inviteTokenPresent={Boolean(inviteToken)}
        sessionNotice={sessionNotice}
      />
    )
  }

  if (!activeWorkspace) {
    return (
      <WorkspaceChooser
        user={currentUser}
        workspaces={workspaces}
        pendingInvitations={pendingInvitations}
        inviteToken={inviteToken}
        onClearInviteToken={handleClearInviteToken}
        onSelectWorkspace={handleSelectWorkspace}
        onRefreshSession={refreshSession}
        onLogout={handleLogout}
      />
    )
  }

  const openIncidentsCount = overview?.openIncidentsCount ?? 0

  return (
    <Routes>
      <Route
        element={
          <AppLayout
            currentUser={currentUser}
            workspaces={workspaces}
            activeWorkspace={activeWorkspace}
            pendingInvitations={pendingInvitations}
            inviteToken={inviteToken}
            openIncidentsCount={openIncidentsCount}
            title={title}
            collapsed={collapsed}
            setCollapsed={setCollapsed}
            mobileOpen={mobileOpen}
            setMobileOpen={setMobileOpen}
            workspaceMenuOpen={workspaceMenuOpen}
            setWorkspaceMenuOpen={setWorkspaceMenuOpen}
            endpointSearch={endpointSearch}
            onEndpointSearchChange={handleEndpointSearchChange}
            onSelectWorkspace={handleSelectWorkspace}
            onOpenWorkspaceChooser={handleOpenWorkspaceChooser}
            onLogout={handleLogout}
            modalEndpoint={modalEndpoint}
            modalInitialTab={modalInitialTab}
            closeModal={() => setModalEndpoint(undefined)}
            onModalSaved={(saved, isEdit) => {
              setModalEndpoint(undefined)
              notify(isEdit ? `Updated ${saved.name}` : `Added ${saved.name}`)
              refreshAll()
            }}
            checksModalEndpoint={checksModalEndpoint}
            closeChecksModal={() => setChecksModalEndpoint(null)}
            checksLoading={checksLoading}
            checksError={checksError}
            checksList={checksList}
            aiStatus={aiStatus}
            pendingEndpointDelete={pendingEndpointDelete}
            cancelDeleteEndpoint={() => setPendingEndpointDelete(null)}
            confirmDeleteEndpoint={handleConfirmDeleteEndpoint}
            busyEndpointId={busyEndpointId}
            toast={toast}
          />
        }
      >
        <Route
          path="/overview"
          element={
            <Overview
              overview={overview}
              loading={loadingOverview}
              error={overviewError}
              range={overviewRange}
              setRange={setOverviewRange}
              openCreateModal={() => {
                setModalInitialTab('Configuration')
                setModalEndpoint(null)
              }}
              onEdit={(ep, initialTab = 'Configuration') => {
                setModalInitialTab(initialTab)
                setModalEndpoint(ep)
              }}
              onToggleEnabled={handleToggleEnabled}
              onDelete={handleDeleteEndpoint}
              onRetry={() => void loadOverview()}
              busyEndpointId={busyEndpointId}
            />
          }
        />
        <Route
          path="/endpoints"
          element={
            <Endpoints
              endpoints={endpoints}
              loading={loadingEndpoints}
              error={endpointsError}
              search={endpointSearch}
              setSearch={setEndpointSearch}
              methodFilter={methodFilter}
              setMethodFilter={setMethodFilter}
              statusFilter={statusFilter}
              setStatusFilter={setStatusFilter}
              openCreateModal={() => {
                setModalInitialTab('Configuration')
                setModalEndpoint(null)
              }}
              onEdit={(ep, initialTab = 'Configuration') => {
                setModalInitialTab(initialTab)
                setModalEndpoint(ep)
              }}
              onToggleEnabled={handleToggleEnabled}
              onDelete={handleDeleteEndpoint}
              onInspectChecks={handleInspectChecks}
              onRetry={() => void loadEndpoints()}
              busyEndpointId={busyEndpointId}
            />
          }
        />
        <Route path="/testing" element={<Testing />} />
        <Route
          path="/monitoring"
          element={
            <Monitoring
              endpoints={endpoints}
              overview={overview}
              loading={loadingEndpoints}
              error={endpointsError || overviewError}
              onToggleEnabled={handleToggleEnabled}
              onEdit={(ep) => {
                setModalInitialTab('Configuration')
                setModalEndpoint(ep)
              }}
              onRetry={refreshAll}
              busyEndpointId={busyEndpointId}
              openCreateModal={() => {
                setModalInitialTab('Configuration')
                setModalEndpoint(null)
              }}
            />
          }
        />
        <Route
          path="/analytics"
          element={
            <Analytics
              overview={analyticsData}
              endpoints={endpoints}
              range={analyticsRange}
              setRange={setAnalyticsRange}
              loading={loadingAnalytics}
              error={analyticsError}
              onRetry={() => void loadAnalytics()}
            />
          }
        />
        <Route
          path="/incidents"
          element={
            <Incidents
              incidents={incidents}
              loading={loadingIncidents}
              error={incidentsError}
              statusFilter={incidentFilter}
              setStatusFilter={setIncidentFilter}
              aiStatus={aiStatus}
              onRetry={() => void loadIncidents()}
            />
          }
        />
        <Route
          path="/team"
          element={
            <TeamPage
              currentUser={currentUser}
              workspace={activeWorkspace}
              onWorkspacesChanged={refreshSession}
              onNotify={notify}
            />
          }
        />
        <Route
          path="/settings"
          element={
            <SettingsPage
              user={currentUser}
              workspace={activeWorkspace}
              workspaces={workspaces}
              aiStatus={aiStatus}
              onAiStatusChanged={() => void loadAiStatus()}
              onSwitchWorkspace={() => void handleOpenWorkspaceChooser()}
              onLogout={() => void handleLogout()}
              onProfileUpdated={setCurrentUser}
              onWorkspaceRenamed={(updatedWorkspace) =>
                setWorkspaces((current) =>
                  current.map((item) =>
                    item.id === updatedWorkspace.id ? updatedWorkspace : item,
                  ),
                )
              }
              onDefaultWorkspaceChanged={(defaultWorkspaceId) =>
                setCurrentUser((current) =>
                  current ? { ...current, defaultWorkspaceId } : current,
                )
              }
            />
          }
        />
      </Route>
      <Route path="/" element={<RedirectToOverview />} />
      <Route path="*" element={<RedirectToOverview />} />
    </Routes>
  )
}
