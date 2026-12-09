import { FormEvent, useEffect, useState } from 'react'
import { ApiError, InvitationItem, UserItem, WorkspaceItem, apiClient } from '../api/client'
import { formatTimestamp } from '../utils/formatters'

interface WorkspaceChooserProps {
  user: UserItem
  workspaces: WorkspaceItem[]
  pendingInvitations: InvitationItem[]
  inviteToken: string | null
  onClearInviteToken: () => void
  onSelectWorkspace: (workspace: WorkspaceItem) => Promise<void>
  onRefreshSession: () => Promise<void>
  onLogout: () => Promise<void>
}

export function WorkspaceChooser({
  user,
  workspaces,
  pendingInvitations,
  inviteToken,
  onClearInviteToken,
  onSelectWorkspace,
  onRefreshSession,
  onLogout,
}: WorkspaceChooserProps) {
  const [selectingId, setSelectingId] = useState<string | null>(null)
  const [respondingInviteId, setRespondingInviteId] = useState<string | null>(null)
  const [newWorkspaceName, setNewWorkspaceName] = useState('')
  const [creatingWorkspace, setCreatingWorkspace] = useState(false)
  const [showCreateForm, setShowCreateForm] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const [tokenInvite, setTokenInvite] = useState<InvitationItem | null>(null)
  const [tokenLoading, setTokenLoading] = useState(false)
  const [tokenError, setTokenError] = useState<string | null>(null)
  const [tokenActionBusy, setTokenActionBusy] = useState(false)

  useEffect(() => {
    if (!inviteToken) {
      setTokenInvite(null)
      setTokenError(null)
      return
    }

    let cancelled = false
    setTokenLoading(true)
    setTokenError(null)
    apiClient
      .getInvitationByToken(inviteToken)
      .then((res) => {
        if (!cancelled) {
          setTokenInvite(res.invitation)
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setTokenInvite(null)
          setTokenError(
            err instanceof ApiError
              ? err.message
              : 'Unable to load invitation link details.',
          )
        }
      })
      .finally(() => {
        if (!cancelled) setTokenLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [inviteToken])

  const handleOpenWorkspace = async (workspace: WorkspaceItem) => {
    setError(null)
    setSelectingId(workspace.id)
    try {
      await onSelectWorkspace(workspace)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to open workspace')
    } finally {
      setSelectingId(null)
    }
  }

  const handleCreateWorkspace = async (e: FormEvent) => {
    e.preventDefault()
    if (!newWorkspaceName.trim()) {
      setError('Enter a name for the shared workspace.')
      return
    }
    setError(null)
    setCreatingWorkspace(true)
    try {
      const res = await apiClient.createWorkspace(newWorkspaceName.trim())
      setNewWorkspaceName('')
      setShowCreateForm(false)
      await onRefreshSession()
      await onSelectWorkspace(res.workspace)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create workspace')
    } finally {
      setCreatingWorkspace(false)
    }
  }

  const handleRespondToInvitation = async (
    invitation: InvitationItem,
    action: 'accept' | 'decline',
  ) => {
    setError(null)
    setNotice(null)
    setRespondingInviteId(invitation.id)
    try {
      if (action === 'accept') {
        const res = await apiClient.acceptInvitation(invitation.id)
        setNotice(`Joined "${res.workspace.name}". You can now open it below.`)
      } else {
        await apiClient.declineInvitation(invitation.id)
        setNotice(`Declined invitation to "${invitation.workspaceName}".`)
      }
      if (tokenInvite?.id === invitation.id) {
        onClearInviteToken()
      }
      await onRefreshSession()
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to ${action} invitation`)
    } finally {
      setRespondingInviteId(null)
    }
  }

  const handleRespondToTokenInvite = async (action: 'accept' | 'decline') => {
    if (!inviteToken) return
    setTokenError(null)
    setNotice(null)
    setTokenActionBusy(true)
    try {
      if (action === 'accept') {
        const res = await apiClient.acceptInvitationByToken(inviteToken)
        setNotice(`Joined "${res.workspace.name}".`)
      } else {
        await apiClient.declineInvitationByToken(inviteToken)
        setNotice('Invitation declined.')
      }
      onClearInviteToken()
      await onRefreshSession()
    } catch (err) {
      setTokenError(err instanceof Error ? err.message : `Failed to ${action} invitation`)
    } finally {
      setTokenActionBusy(false)
    }
  }

  return (
    <div className="chooser-shell">
      <header className="chooser-header">
        <div className="logo">
          <span className="logo-mark">
            <span />
          </span>
          <span>
            API <b>Sentinel</b>
          </span>
        </div>

        <div className="chooser-user-bar">
          <div className="chooser-user-meta">
            <b>{user.name}</b>
            <small>{user.email}</small>
          </div>
          <button type="button" className="btn secondary" onClick={() => void onLogout()}>
            Sign out
          </button>
        </div>
      </header>

      <main className="chooser-main">
        <div className="chooser-heading">
          <div>
            <h1>Select a workspace</h1>
            <p>
              Choose your personal workspace or an accepted team workspace to manage endpoints and
              monitoring schedules.
            </p>
          </div>
          <button
            type="button"
            className="btn secondary"
            onClick={() => setShowCreateForm((prev) => !prev)}
          >
            {showCreateForm ? 'Cancel' : '+ New shared workspace'}
          </button>
        </div>

        {error && (
          <div className="error-banner" role="alert">
            <span>{error}</span>
          </div>
        )}

        {notice && <div className="modal-alert info chooser-notice">{notice}</div>}

        {inviteToken && (
          <section className="card chooser-section invite-link-card">
            <div className="card-title">
              <div>
                <h3>Invitation link</h3>
                <p>Reviewing invitation opened from URL</p>
              </div>
              <button type="button" className="btn ghost" onClick={onClearInviteToken}>
                Dismiss
              </button>
            </div>

            {tokenLoading ? (
              <div className="loading-state">
                <span className="spinner" />
                <span>Checking invitation...</span>
              </div>
            ) : tokenError ? (
              <div className="modal-alert error chooser-inline-msg" role="alert">
                {tokenError}
              </div>
            ) : tokenInvite ? (
              <div className="invite-row">
                <div>
                  <b>{tokenInvite.workspaceName}</b>
                  <p>
                    Invited by {tokenInvite.invitedBy?.name ?? tokenInvite.invitedBy?.email ?? 'Owner'}{' '}
                    as <b>{tokenInvite.role}</b> • Status: <b>{tokenInvite.status}</b>
                  </p>
                  <small>Expires {formatTimestamp(tokenInvite.expiresAt)}</small>
                </div>
                <div className="invite-actions">
                  {tokenInvite.status === 'pending' && !tokenInvite.isExpired ? (
                    <>
                      <button
                        type="button"
                        className="btn primary"
                        disabled={tokenActionBusy}
                        onClick={() => void handleRespondToTokenInvite('accept')}
                      >
                        Accept
                      </button>
                      <button
                        type="button"
                        className="btn secondary"
                        disabled={tokenActionBusy}
                        onClick={() => void handleRespondToTokenInvite('decline')}
                      >
                        Decline
                      </button>
                    </>
                  ) : (
                    <span className="auth-pill static">
                      {tokenInvite.isExpired ? 'Expired' : tokenInvite.status}
                    </span>
                  )}
                </div>
              </div>
            ) : null}
          </section>
        )}

        {showCreateForm && (
          <form className="card chooser-create-form" onSubmit={handleCreateWorkspace}>
            <input
              type="text"
              placeholder="Team workspace name (e.g. Payments Platform)"
              value={newWorkspaceName}
              onChange={(e) => setNewWorkspaceName(e.target.value)}
              maxLength={120}
            />
            <button type="submit" className="btn primary" disabled={creatingWorkspace}>
              {creatingWorkspace ? 'Creating...' : 'Create workspace'}
            </button>
          </form>
        )}

        <section className="chooser-section">
          <div className="chooser-section-head">
            <h2>Your workspaces</h2>
            <span>{workspaces.length} accessible</span>
          </div>

          <div className="workspace-grid">
            {workspaces.map((ws) => (
              <div key={ws.id} className="card workspace-card">
                <div className="workspace-card-top">
                  <span className={`workspace-avatar ${ws.type}`}>
                    {ws.name
                      .split(/\s+/)
                      .map((part) => part[0] ?? '')
                      .join('')
                      .slice(0, 2)
                      .toUpperCase() || 'WS'}
                  </span>
                  <div className="workspace-badges">
                    <span className={`auth-pill ${ws.type === 'personal' ? 'ready' : 'static'}`}>
                      {ws.type === 'personal' ? 'Personal' : 'Shared'}
                    </span>
                    <span className="auth-pill static">
                      {ws.role === 'owner' ? 'Owner' : 'Member'}
                    </span>
                  </div>
                </div>
                <h3>{ws.name}</h3>
                <p>
                  {ws.memberCount} member{ws.memberCount === 1 ? '' : 's'}
                </p>
                <button
                  type="button"
                  className="btn primary"
                  disabled={selectingId === ws.id}
                  onClick={() => void handleOpenWorkspace(ws)}
                >
                  {selectingId === ws.id ? 'Opening...' : 'Open workspace'}
                </button>
              </div>
            ))}
          </div>
        </section>

        <section className="card chooser-section pending-invites-card">
          <div className="chooser-section-head">
            <h2>Pending invitations</h2>
            <span>{pendingInvitations.length} pending</span>
          </div>
          <p className="chooser-subcopy">
            Workspaces you are invited to only become accessible after you explicitly accept.
          </p>

          {pendingInvitations.length === 0 ? (
            <div className="empty-state compact-empty">
              <h3>No pending invitations</h3>
              <p>
                When a workspace owner invites <b>{user.email}</b>, the invitation will appear here.
              </p>
            </div>
          ) : (
            <div className="invite-list">
              {pendingInvitations.map((inv) => {
                const busy = respondingInviteId === inv.id
                return (
                  <div className="invite-row" key={inv.id}>
                    <div>
                      <b>{inv.workspaceName}</b>
                      <p>
                        Invited by{' '}
                        {inv.invitedBy
                          ? `${inv.invitedBy.name} (${inv.invitedBy.email})`
                          : 'Workspace owner'}{' '}
                        • Role: <b>{inv.role}</b>
                      </p>
                      <small>Expires {formatTimestamp(inv.expiresAt)}</small>
                    </div>
                    <div className="invite-actions">
                      <button
                        type="button"
                        className="btn primary"
                        disabled={busy}
                        onClick={() => void handleRespondToInvitation(inv, 'accept')}
                      >
                        Accept
                      </button>
                      <button
                        type="button"
                        className="btn secondary"
                        disabled={busy}
                        onClick={() => void handleRespondToInvitation(inv, 'decline')}
                      >
                        Decline
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </section>
      </main>
    </div>
  )
}
