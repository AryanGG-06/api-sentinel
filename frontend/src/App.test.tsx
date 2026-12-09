import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { BrowserRouter, MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { AuthSessionPayload, setClientWorkspaceId } from './api/client'

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function makeOverview() {
  return {
    range: '24h',
    counts: {
      total: 0,
      enabled: 0,
      paused: 0,
      operational: 0,
      degraded: 0,
      failed: 0,
      pending: 0,
    },
    checks: {
      totalInRange: 0,
      failedInRange: 0,
      checksToday: 0,
      averageResponseTimeMs: null,
      p95ResponseTimeMs: null,
      successRatePercent: null,
    },
    openIncidentsCount: 0,
    responseTimeSeries: [],
    statusDistribution: { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0, networkError: 0 },
    recentEndpoints: [],
    recentIncidents: [],
  }
}

describe('API Sentinel authentication validation, split-screen auth UI, and workspace flow', () => {
  afterEach(() => {
    cleanup()
    setClientWorkspaceId(null)
    vi.restoreAllMocks()
    window.history.replaceState({}, '', '/')
  })

  it('validates required names, phone number for selected country, 8-char password length, exact password match, and toggles password visibility', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/auth/me')) {
        return jsonResponse({ error: { code: 'UNAUTHORIZED', message: 'Not signed in' } }, 401)
      }
      return jsonResponse({ error: { code: 'NOT_FOUND', message: 'Unexpected call' } }, 404)
    })
    vi.stubGlobal('fetch', fetchMock)

    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    )
    await screen.findByText('Sign in to API Sentinel')

    // Sign in only shows email and password, with show/hide toggle
    expect(screen.getByLabelText('Email address')).toHaveAttribute('autocomplete', 'email')
    const signInPwd = screen.getByLabelText('Password')
    expect(signInPwd).toHaveAttribute('type', 'password')
    fireEvent.click(screen.getByRole('button', { name: 'Show password' }))
    expect(signInPwd).toHaveAttribute('type', 'text')
    expect(screen.queryByLabelText('First name')).not.toBeInTheDocument()

    // Switch to Create account
    fireEvent.click(screen.getByRole('tab', { name: 'Create account' }))

    // Submit empty form to check required fields
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }))
    expect(await screen.findByText('First name is required.')).toBeInTheDocument()
    expect(screen.getByText('Last name is required.')).toBeInTheDocument()
    expect(screen.getByText('Email address is required.')).toBeInTheDocument()
    expect(screen.getByText('Phone number is required.')).toBeInTheDocument()
    expect(screen.getByText('Password must be at least 8 characters.')).toBeInTheDocument()
    expect(screen.getByText('Confirm your password.')).toBeInTheDocument()

    // Enter invalid phone number, short password (<8), and mismatched confirm password
    fireEvent.change(screen.getByLabelText('First name'), { target: { value: 'Alex' } })
    fireEvent.change(screen.getByLabelText('Last name'), { target: { value: 'Rivera' } })
    fireEvent.change(screen.getByLabelText('Email address'), {
      target: { value: 'alex@example.com' },
    })
    fireEvent.change(screen.getByLabelText('Country'), { target: { value: 'US' } })
    fireEvent.change(screen.getByLabelText('Phone number'), { target: { value: '1234567890' } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: '7chars!' } })
    fireEvent.change(screen.getByLabelText('Confirm password'), {
      target: { value: 'different123' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }))

    expect(await screen.findByText('Enter a valid phone number for US.')).toBeInTheDocument()
    expect(screen.getByText('Password must be at least 8 characters.')).toBeInTheDocument()
    expect(screen.getByText('Passwords do not match.')).toBeInTheDocument()

    // Show/hide toggle works on both password fields in Create account mode
    const regPwd = screen.getByLabelText('Password')
    const regConfirm = screen.getByLabelText('Confirm password')
    fireEvent.click(screen.getByRole('button', { name: 'Show password' }))
    fireEvent.click(screen.getByRole('button', { name: 'Show confirm password' }))
    expect(regPwd).toHaveAttribute('type', 'text')
    expect(regConfirm).toHaveAttribute('type', 'text')

    // No registration POST should have fired while client validation failed
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('registers with valid split fields and an 8-char password with spaces, accepts pending invite, and opens workspace', async () => {
    const personalWs = {
      id: 'ws-personal-1',
      name: 'Personal Workspace',
      type: 'personal' as const,
      role: 'owner' as const,
      isPersonal: true,
      memberCount: 1,
      joinedAt: '2026-12-06T00:00:00.000Z',
      createdAt: '2026-12-06T00:00:00.000Z',
    }
    const invitedWs = {
      id: 'ws-team-2',
      name: 'Platform Team',
      type: 'shared' as const,
      role: 'member' as const,
      isPersonal: false,
      memberCount: 2,
      joinedAt: '2026-12-06T01:00:00.000Z',
      createdAt: '2026-12-05T00:00:00.000Z',
    }
    const pendingInvite = {
      id: 'inv-1',
      workspaceId: invitedWs.id,
      workspaceName: invitedWs.name,
      workspaceType: 'shared' as const,
      invitedEmail: 'alex@example.com',
      invitedBy: { id: 'u-owner', name: 'Owner User', email: 'owner@example.com' },
      role: 'member' as const,
      status: 'pending' as const,
      isExpired: false,
      expiresAt: '2026-12-13T00:00:00.000Z',
      respondedAt: null,
      createdAt: '2026-12-06T00:00:00.000Z',
    }

    let accepted = false
    let activeWorkspaceId: string | null = null
    let registeredBody: Record<string, unknown> | null = null

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      const headers = new Headers(init?.headers)

      if (url.endsWith('/auth/me')) {
        if (!accepted && activeWorkspaceId === null && fetchMock.mock.calls.length === 1) {
          return jsonResponse({ error: { code: 'UNAUTHORIZED', message: 'Not signed in' } }, 401)
        }
        const session: AuthSessionPayload = {
          user: {
            id: 'u-alex',
            firstName: 'Alex',
            lastName: 'Rivera',
            name: 'Alex Rivera',
            email: 'alex@example.com',
            phone: '+442079460958',
            createdAt: '2026-12-06T00:00:00.000Z',
          },
          workspaces: accepted ? [personalWs, invitedWs] : [personalWs],
          activeWorkspaceId,
          pendingInvitations: accepted ? [] : [pendingInvite],
        }
        return jsonResponse(session)
      }

      if (url.endsWith('/auth/register') && method === 'POST') {
        registeredBody = JSON.parse(String(init?.body)) as Record<string, unknown>
        const session: AuthSessionPayload = {
          user: {
            id: 'u-alex',
            firstName: 'Alex',
            lastName: 'Rivera',
            name: 'Alex Rivera',
            email: 'alex@example.com',
            phone: '+442079460958',
            createdAt: '2026-12-06T00:00:00.000Z',
          },
          workspaces: [personalWs],
          activeWorkspaceId: null,
          pendingInvitations: [pendingInvite],
        }
        return jsonResponse(session, 201)
      }

      if (url.endsWith(`/invitations/${pendingInvite.id}/accept`) && method === 'POST') {
        accepted = true
        return jsonResponse({
          invitation: { ...pendingInvite, status: 'accepted' },
          workspace: invitedWs,
          alreadyAccepted: false,
        })
      }

      if (url.endsWith(`/workspaces/${invitedWs.id}/select`) && method === 'POST') {
        activeWorkspaceId = invitedWs.id
        return jsonResponse({ workspace: invitedWs, activeWorkspaceId: invitedWs.id })
      }

      if (url.includes('/overview')) {
        expect(headers.get('x-workspace-id')).toBe(invitedWs.id)
        return jsonResponse(makeOverview())
      }

      if (url.endsWith('/endpoints')) {
        expect(headers.get('x-workspace-id')).toBe(invitedWs.id)
        return jsonResponse({ endpoints: [], total: 0 })
      }

      return jsonResponse({ error: { code: 'NOT_FOUND', message: `Unhandled ${method} ${url}` } }, 404)
    })

    vi.stubGlobal('fetch', fetchMock)

    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    )
    await screen.findByText('Sign in to API Sentinel')

    fireEvent.click(screen.getByRole('tab', { name: 'Create account' }))
    fireEvent.change(screen.getByLabelText('First name'), { target: { value: '  Alex ' } })
    fireEvent.change(screen.getByLabelText('Last name'), { target: { value: ' Rivera ' } })
    fireEvent.change(screen.getByLabelText('Email address'), {
      target: { value: ' Alex@Example.com ' },
    })
    fireEvent.change(screen.getByLabelText('Country'), { target: { value: 'GB' } })
    fireEvent.change(screen.getByLabelText('Phone number'), { target: { value: '020 7946 0958' } })

    const passwordWithSpaces = '  abcdef'
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: passwordWithSpaces } })
    fireEvent.change(screen.getByLabelText('Confirm password'), {
      target: { value: passwordWithSpaces },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }))

    await screen.findByText('Select a workspace')
    expect(registeredBody).toEqual({
      firstName: 'Alex',
      lastName: 'Rivera',
      email: 'alex@example.com',
      phoneCountry: 'GB',
      phone: '020 7946 0958',
      password: passwordWithSpaces,
      confirmPassword: passwordWithSpaces,
    })

    expect(screen.getByText('1 accessible')).toBeInTheDocument()
    expect(screen.getByText('1 pending')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Accept' }))
    await waitFor(() => {
      expect(screen.getByText('2 accessible')).toBeInTheDocument()
    })

    const openButtons = screen.getAllByRole('button', { name: 'Open workspace' })
    fireEvent.click(openButtons[1]!)

    await screen.findByText('Monitoring Overview')
    expect(screen.queryByText('Local Workspace')).not.toBeInTheDocument()
    expect(screen.getAllByText('Platform Team').length).toBeGreaterThan(0)
  })
})

describe('API Sentinel client-side routing with React Router', () => {
  afterEach(() => {
    cleanup()
    setClientWorkspaceId(null)
    vi.restoreAllMocks()
    window.history.replaceState({}, '', '/')
  })

  function createWorkspaceSessionMock(options?: {
    activeWorkspaceId?: string | null
    unauthenticatedInitially?: boolean
  }) {
    const personalWs = {
      id: 'ws-personal-1',
      name: 'Personal Workspace',
      type: 'personal' as const,
      role: 'owner' as const,
      isPersonal: true,
      memberCount: 1,
      joinedAt: '2026-12-06T00:00:00.000Z',
      createdAt: '2026-12-06T00:00:00.000Z',
    }
    const teamWs = {
      id: 'ws-team-2',
      name: 'Platform Team',
      type: 'shared' as const,
      role: 'member' as const,
      isPersonal: false,
      memberCount: 2,
      joinedAt: '2026-12-06T01:00:00.000Z',
      createdAt: '2026-12-05T00:00:00.000Z',
    }
    const user = {
      id: 'u-alex',
      firstName: 'Alex',
      lastName: 'Rivera',
      name: 'Alex Rivera',
      email: 'alex@example.com',
      phone: '+14155552671',
      createdAt: '2026-12-06T00:00:00.000Z',
    }

    let signedIn = !options?.unauthenticatedInitially
    let activeWorkspaceId: string | null =
      options?.activeWorkspaceId === undefined ? personalWs.id : options.activeWorkspaceId

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'

      if (url.endsWith('/auth/me')) {
        if (!signedIn) {
          return jsonResponse({ error: { code: 'UNAUTHORIZED', message: 'Not signed in' } }, 401)
        }
        const session: AuthSessionPayload = {
          user,
          workspaces: [personalWs, teamWs],
          activeWorkspaceId,
          pendingInvitations: [],
        }
        return jsonResponse(session)
      }

      if (url.endsWith('/auth/login') && method === 'POST') {
        signedIn = true
        const session: AuthSessionPayload = {
          user,
          workspaces: [personalWs, teamWs],
          activeWorkspaceId,
          pendingInvitations: [],
        }
        return jsonResponse(session)
      }

      if (url.includes('/workspaces/') && url.endsWith('/select') && method === 'POST') {
        const match = url.match(/\/workspaces\/([^/]+)\/select$/)
        activeWorkspaceId = match ? decodeURIComponent(match[1]!) : personalWs.id
        const selected = activeWorkspaceId === teamWs.id ? teamWs : personalWs
        return jsonResponse({ workspace: selected, activeWorkspaceId })
      }

      if (url.endsWith('/workspaces/deselect') && method === 'POST') {
        activeWorkspaceId = null
        return jsonResponse({ activeWorkspaceId: null })
      }

      if (url.includes('/workspaces/') && url.endsWith('/members')) {
        return jsonResponse({
          members: [
            {
              userId: user.id,
              name: user.name,
              email: user.email,
              role: 'owner',
              isPersonal: true,
              joinedAt: '2026-12-06T00:00:00.000Z',
            },
          ],
        })
      }

      if (url.includes('/workspaces/') && url.endsWith('/invitations')) {
        return jsonResponse({ invitations: [] })
      }

      if (url.includes('/invitations/token/')) {
        return jsonResponse({
          invitation: {
            id: 'inv-token-1',
            workspaceId: teamWs.id,
            workspaceName: teamWs.name,
            workspaceType: 'shared',
            invitedEmail: user.email,
            invitedBy: { id: 'u-owner', name: 'Owner User', email: 'owner@example.com' },
            role: 'member',
            status: 'pending',
            isExpired: false,
            expiresAt: '2026-12-13T00:00:00.000Z',
            respondedAt: null,
            createdAt: '2026-12-06T00:00:00.000Z',
          },
        })
      }

      if (url.includes('/overview')) {
        return jsonResponse(makeOverview())
      }

      if (url.endsWith('/endpoints')) {
        return jsonResponse({ endpoints: [], total: 0 })
      }

      if (url.includes('/incidents')) {
        return jsonResponse({ incidents: [] })
      }

      return jsonResponse({ error: { code: 'NOT_FOUND', message: `Unhandled ${method} ${url}` } }, 404)
    })

    return { fetchMock, personalWs, teamWs }
  }

  it('navigates across routes via sidebar links and in-app actions, updates URL and active state, and supports browser Back/Forward', async () => {
    const { fetchMock } = createWorkspaceSessionMock()
    vi.stubGlobal('fetch', fetchMock)

    window.history.replaceState({}, '', '/')
    render(
      <BrowserRouter>
        <App />
      </BrowserRouter>,
    )

    await screen.findByRole('heading', { name: 'Monitoring Overview' })
    expect(window.location.pathname).toBe('/overview')
    expect(screen.getByRole('link', { name: 'Overview' })).toHaveClass('active')

    // Sidebar link navigation updates URL and active link while keeping shared shell mounted
    fireEvent.click(screen.getByRole('link', { name: 'API Endpoints' }))
    await screen.findByRole('heading', { name: 'API Endpoints' })
    expect(window.location.pathname).toBe('/endpoints')
    expect(screen.getByRole('link', { name: 'API Endpoints' })).toHaveClass('active')
    expect(screen.getByRole('link', { name: 'Overview' })).not.toHaveClass('active')
    expect(screen.getByRole('button', { name: 'Switch workspace' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('link', { name: 'Manual Testing' }))
    await screen.findByRole('heading', { name: 'Manual API Testing' })
    expect(window.location.pathname).toBe('/testing')

    fireEvent.click(screen.getByRole('link', { name: 'Settings' }))
    await screen.findByRole('heading', { name: 'Settings' })
    expect(window.location.pathname).toBe('/settings')

    // Browser Back and Forward navigation
    await act(async () => {
      window.history.back()
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    await screen.findByRole('heading', { name: 'Manual API Testing' })
    expect(window.location.pathname).toBe('/testing')
    expect(screen.getByRole('link', { name: 'Manual Testing' })).toHaveClass('active')

    await act(async () => {
      window.history.forward()
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    await screen.findByRole('heading', { name: 'Settings' })
    expect(window.location.pathname).toBe('/settings')

    // In-app navigation: notification bell -> /incidents, Overview View all -> /endpoints, topbar search -> /endpoints
    fireEvent.click(screen.getByTitle('View incidents'))
    await screen.findByRole('heading', { name: 'Incidents' })
    expect(window.location.pathname).toBe('/incidents')

    fireEvent.click(screen.getByRole('link', { name: 'Overview' }))
    await screen.findByRole('heading', { name: 'Monitoring Overview' })
    fireEvent.click(screen.getByRole('link', { name: 'View all' }))
    await screen.findByRole('heading', { name: 'API Endpoints' })
    expect(window.location.pathname).toBe('/endpoints')

    fireEvent.click(screen.getByRole('link', { name: 'Analytics' }))
    await screen.findByRole('heading', { name: 'Performance Analytics' })
    expect(window.location.pathname).toBe('/analytics')

    fireEvent.change(screen.getByPlaceholderText('Filter endpoints...'), {
      target: { value: 'health' },
    })
    await screen.findByRole('heading', { name: 'API Endpoints' })
    expect(window.location.pathname).toBe('/endpoints')
  })

  it('supports deep links on refresh and redirects unknown paths to /overview', async () => {
    const { fetchMock } = createWorkspaceSessionMock()
    vi.stubGlobal('fetch', fetchMock)

    render(
      <MemoryRouter initialEntries={['/monitoring']}>
        <App />
      </MemoryRouter>,
    )

    await screen.findByRole('heading', { name: 'Automated Monitoring' })
    expect(screen.getByRole('link', { name: 'Automated Monitoring' })).toHaveClass('active')

    cleanup()

    window.history.replaceState({}, '', '/some/unknown/path')
    render(
      <BrowserRouter>
        <App />
      </BrowserRouter>,
    )

    await screen.findByRole('heading', { name: 'Monitoring Overview' })
    expect(window.location.pathname).toBe('/overview')
  })

  it('preserves deep-linked route across unauthenticated sign-in and workspace selection, and resets to /overview when switching workspaces', async () => {
    const { fetchMock } = createWorkspaceSessionMock({
      unauthenticatedInitially: true,
      activeWorkspaceId: null,
    })
    vi.stubGlobal('fetch', fetchMock)

    window.history.replaceState({}, '', '/monitoring')
    render(
      <BrowserRouter>
        <App />
      </BrowserRouter>,
    )

    await screen.findByText('Sign in to API Sentinel')
    expect(window.location.pathname).toBe('/monitoring')

    fireEvent.change(screen.getByLabelText('Email address'), {
      target: { value: 'alex@example.com' },
    })
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'password123' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))

    await screen.findByText('Select a workspace')
    expect(window.location.pathname).toBe('/monitoring')

    const openButtons = screen.getAllByRole('button', { name: 'Open workspace' })
    fireEvent.click(openButtons[0]!)

    await screen.findByRole('heading', { name: 'Automated Monitoring' })
    expect(window.location.pathname).toBe('/monitoring')

    // Navigate to /team then switch workspace from sidebar switcher -> navigates to /overview
    fireEvent.click(screen.getByRole('link', { name: 'Team Members' }))
    await screen.findByRole('heading', { name: 'Team Members' })
    expect(window.location.pathname).toBe('/team')

    fireEvent.click(screen.getByRole('button', { name: 'Switch workspace' }))
    fireEvent.click(screen.getByRole('button', { name: /Platform Team/i }))

    await screen.findByRole('heading', { name: 'Monitoring Overview' })
    expect(window.location.pathname).toBe('/overview')
  })

  it('preserves ?invite=... token across root redirect, auth screen, and workspace chooser review', async () => {
    const { fetchMock } = createWorkspaceSessionMock({
      unauthenticatedInitially: false,
      activeWorkspaceId: 'ws-personal-1',
    })
    vi.stubGlobal('fetch', fetchMock)

    window.history.replaceState({}, '', '/?invite=tok-456')
    render(
      <BrowserRouter>
        <App />
      </BrowserRouter>,
    )

    await screen.findByText('Workspace invitation link detected')
    expect(window.location.pathname).toBe('/overview')
    expect(window.location.search).toBe('?invite=tok-456')

    fireEvent.click(screen.getByRole('button', { name: 'Review invitation' }))
    await screen.findByText('Invitation link')
    await screen.findByText(/Invited by Owner User/i)
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/invitations/token/tok-456'),
      expect.any(Object),
    )

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    await waitFor(() => {
      expect(window.location.search).toBe('')
    })
  })

  it('supports request body modes and Auto vs Custom headers in Manual API Testing', async () => {
    const { fetchMock } = createWorkspaceSessionMock()
    let sentTestPayload: Record<string, unknown> | null = null
    const wrappedFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/endpoints/test-connection') && init?.method === 'POST') {
        sentTestPayload = JSON.parse(String(init.body)) as Record<string, unknown>
        return jsonResponse({
          result: {
            checkedAt: '2026-12-06T00:00:00.000Z',
            statusCode: 200,
            responseTimeMs: 18,
            outcome: 'operational',
            error: null,
            responseSizeBytes: 12,
          },
        })
      }
      return fetchMock(input, init)
    })
    vi.stubGlobal('fetch', wrappedFetch)

    render(
      <MemoryRouter initialEntries={['/testing']}>
        <App />
      </MemoryRouter>,
    )

    await screen.findByRole('heading', { name: 'Manual API Testing' })
    expect(screen.getByRole('radio', { name: 'None' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.queryByText(/GET request bodies are non-standard/i)).not.toBeInTheDocument()
    expect(screen.getByTestId('body-content-type-bar')).toHaveTextContent(
      /No body or automatic Content-Type/i,
    )

    fireEvent.change(screen.getByPlaceholderText('https://api.example.com/v1/health'), {
      target: { value: 'https://api.example.com/v1/oauth/token' },
    })
    fireEvent.click(screen.getByRole('radio', { name: 'x-www-form-urlencoded' }))
    expect(screen.getByTestId('body-content-type-bar')).toHaveTextContent(
      'application/x-www-form-urlencoded',
    )
    fireEvent.change(screen.getByLabelText('Form key 1'), { target: { value: 'grant_type' } })
    fireEvent.change(screen.getByLabelText('Form value 1'), { target: { value: 'client_credentials' } })

    fireEvent.click(screen.getByRole('button', { name: /Headers/i }))
    const headersTable = screen.getByRole('table', { name: 'Request headers' })
    expect(within(headersTable).getByText('application/x-www-form-urlencoded')).toBeInTheDocument()
    expect(within(headersTable).getByText('api.example.com')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Headers/i })).toHaveTextContent('5') // Host, Content-Type, Content-Length, User-Agent, Accept (custom)

    // Disabling the custom Accept header falls back to Auto Accept (*/*) and excludes custom Accept from payload
    fireEvent.click(screen.getByRole('checkbox', { name: 'Enable header Accept' }))
    expect(within(headersTable).getByText('*/*')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Send request' }))
    await screen.findByText('HTTP 200')
    expect(sentTestPayload).toMatchObject({
      method: 'GET',
      headers: [],
      bodyFormat: 'urlencoded',
      requestBody: {
        mode: 'urlencoded',
        urlencoded: [
          expect.objectContaining({
            key: 'grant_type',
            value: 'client_credentials',
            isSecret: false,
          }),
        ],
      },
    })
  })
})
