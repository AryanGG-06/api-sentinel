import { FormEvent, useCallback, useEffect, useState } from 'react'
import {
  InvitationItem,
  UserItem,
  WorkspaceItem,
  WorkspaceMemberItem,
  apiClient,
} from '../api/client'
import { ConfirmDialog } from './ConfirmDialog'
import { formatTimestamp } from '../utils/formatters'

interface TeamPageProps {
  currentUser: UserItem
  workspace: WorkspaceItem
  onWorkspacesChanged: () => Promise<void>
  onNotify: (message: string) => void
}

export function TeamPage({
  currentUser,
  workspace,
  onWorkspacesChanged,
  onNotify,
}: TeamPageProps) {
  const [members, setMembers] = useState<WorkspaceMemberItem[]>([])
  const [invitations, setInvitations] = useState<InvitationItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const [inviteEmail, setInviteEmail] = useState('')
  const [inviting, setInviting] = useState(false)
  const [latestInviteUrl, setLatestInviteUrl] = useState<string | null>(null)
  const [latestInvitedEmail, setLatestInvitedEmail] = useState<string | null>(null)
  const [copiedLink, setCopiedLink] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [pendingMemberRemoval, setPendingMemberRemoval] = useState<WorkspaceMemberItem | null>(null)

  const isOwner = workspace.role === 'owner'

  const loadTeamData = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const membersPromise = apiClient.listWorkspaceMembers(workspace.id)
      const invitesPromise = isOwner
        ? apiClient.listWorkspaceInvitations(workspace.id)
        : Promise.resolve({ invitations: [] as InvitationItem[] })

      const [membersRes, invitesRes] = await Promise.all([membersPromise, invitesPromise])
      setMembers(membersRes.members)
      setInvitations(invitesRes.invitations)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load workspace members')
    } finally {
      setLoading(false)
    }
  }, [workspace.id, isOwner])

  useEffect(() => {
    setLatestInviteUrl(null)
    setLatestInvitedEmail(null)
    void loadTeamData()
  }, [loadTeamData])

  const handleCreateInvite = async (e: FormEvent) => {
    e.preventDefault()
    if (!inviteEmail.trim()) return

    setError(null)
    setInviting(true)
    setCopiedLink(false)
    try {
      const res = await apiClient.createWorkspaceInvitation(workspace.id, inviteEmail.trim())
      setLatestInviteUrl(res.inviteUrl)
      setLatestInvitedEmail(res.invitation.invitedEmail)
      setInviteEmail('')
      onNotify(`Invitation created for ${res.invitation.invitedEmail}`)
      await loadTeamData()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create invitation')
    } finally {
      setInviting(false)
    }
  }

  const handleCopyInviteLink = async () => {
    if (!latestInviteUrl) return
    try {
      await navigator.clipboard.writeText(latestInviteUrl)
      setCopiedLink(true)
      setTimeout(() => setCopiedLink(false), 2500)
    } catch {
      setError('Could not copy to clipboard automatically. Copy the link from the box below.')
    }
  }

  const handleRevokeInvitation = async (invitation: InvitationItem) => {
    setError(null)
    setBusyId(invitation.id)
    try {
      await apiClient.revokeWorkspaceInvitation(workspace.id, invitation.id)
      onNotify(`Revoked invitation for ${invitation.invitedEmail}`)
      await loadTeamData()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to revoke invitation')
    } finally {
      setBusyId(null)
    }
  }

  const handleRemoveMember = (member: WorkspaceMemberItem) => {
    setPendingMemberRemoval(member)
  }

  const handleConfirmRemoveMember = async () => {
    if (!pendingMemberRemoval) return
    const member = pendingMemberRemoval
    setError(null)
    setBusyId(member.userId)
    try {
      await apiClient.removeWorkspaceMember(workspace.id, member.userId)
      setPendingMemberRemoval(null)
      onNotify(`Removed ${member.email} from ${workspace.name}`)
      await Promise.all([loadTeamData(), onWorkspacesChanged()])
    } catch (err) {
      setPendingMemberRemoval(null)
      setError(err instanceof Error ? err.message : 'Failed to remove member')
    } finally {
      setBusyId(null)
    }
  }

  const pendingCount = invitations.filter((i) => i.status === 'pending' && !i.isExpired).length

  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Team Members</h1>
          <p>
            Manage membership and workspace invitations for <b>{workspace.name}</b>.
          </p>
        </div>
      </div>

      {error && (
        <div className="error-banner" role="alert">
          <span>{error}</span>
          <button type="button" className="btn secondary" onClick={() => void loadTeamData()}>
            Retry
          </button>
        </div>
      )}

      <div className="role-cards">
        <div className="card">
          <span className="role-icon">WS</span>
          <div>
            <b>{workspace.name}</b>
            <p>{workspace.type === 'personal' ? 'Personal workspace' : 'Shared workspace'}</p>
          </div>
          <strong>{workspace.role === 'owner' ? 'Owner' : 'Member'}</strong>
        </div>
        <div className="card">
          <span className="role-icon r1">{members.length}</span>
          <div>
            <b>Active members</b>
            <p>Users with access to endpoints and incidents</p>
          </div>
          <strong>{members.length}</strong>
        </div>
        <div className="card">
          <span className="role-icon r2">{pendingCount}</span>
          <div>
            <b>Pending invitations</b>
            <p>Require recipient acceptance before access</p>
          </div>
          <strong>{isOwner ? pendingCount : '—'}</strong>
        </div>
      </div>

      {isOwner ? (
        <section className="card team-invite-card">
          <div className="card-title">
            <div>
              <h3>Invite a member by email</h3>
              <p>
                No email service is configured in this MVP. Invitations are not emailed; share the
                generated invite link directly, or have the recipient sign in or register with the
                invited email to see it under Pending Invitations.
              </p>
            </div>
          </div>

          <form className="team-invite-form" onSubmit={handleCreateInvite}>
            <input
              type="email"
              placeholder="teammate@company.com"
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              required
            />
            <button type="submit" className="btn primary" disabled={inviting}>
              {inviting ? 'Creating invitation...' : 'Create invite'}
            </button>
          </form>

          {latestInviteUrl && (
            <div className="invite-link-result">
              <div>
                <b>Copyable invite link for {latestInvitedEmail}</b>
                <p>
                  This link is not sent by email. Share it directly with {latestInvitedEmail}.
                </p>
              </div>
              <div className="invite-link-copy-row">
                <input type="text" readOnly value={latestInviteUrl} aria-label="Invite link" />
                <button type="button" className="btn secondary" onClick={() => void handleCopyInviteLink()}>
                  {copiedLink ? 'Copied!' : 'Copy link'}
                </button>
              </div>
            </div>
          )}
        </section>
      ) : (
        <section className="card team-invite-card">
          <div className="card-title">
            <div>
              <h3>Workspace member access</h3>
              <p>
                You are a member of this workspace. Only workspace owners can invite or remove
                members.
              </p>
            </div>
          </div>
        </section>
      )}

      <section className="card data-card team-section-card">
        <div className="card-title">
          <div>
            <h3>Workspace members</h3>
            <p>All users who belong to {workspace.name}</p>
          </div>
        </div>

        {loading && members.length === 0 ? (
          <div className="loading-state">
            <span className="spinner" />
            <span>Loading members...</span>
          </div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Member</th>
                  <th>Role</th>
                  <th>Joined</th>
                  {isOwner && <th>Actions</th>}
                </tr>
              </thead>
              <tbody>
                {members.map((member) => {
                  const isSelf = member.userId === currentUser.id
                  return (
                    <tr key={member.userId}>
                      <td>
                        <div className="person">
                          <span>
                            {member.name
                              .split(/\s+/)
                              .map((p) => p[0] ?? '')
                              .join('')
                              .slice(0, 2)
                              .toUpperCase() || 'U'}
                          </span>
                          <div>
                            <b>
                              {member.name}
                              {isSelf ? ' (You)' : ''}
                            </b>
                            <small>{member.email}</small>
                          </div>
                        </div>
                      </td>
                      <td>
                        <span
                          className={`auth-pill ${member.role === 'owner' ? 'ready' : 'static'}`}
                        >
                          {member.role === 'owner' ? 'Owner' : 'Member'}
                        </span>
                      </td>
                      <td className="muted">{formatTimestamp(member.joinedAt)}</td>
                      {isOwner && (
                        <td>
                          {member.role !== 'owner' ? (
                            <button
                              type="button"
                              className="btn secondary"
                              disabled={busyId === member.userId}
                              onClick={() => void handleRemoveMember(member)}
                            >
                              Remove
                            </button>
                          ) : (
                            <span className="muted">Workspace owner</span>
                          )}
                        </td>
                      )}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {isOwner && (
        <section className="card data-card team-section-card">
          <div className="card-title">
            <div>
              <h3>Workspace invitations</h3>
              <p>Track pending, accepted, and declined invitations for this workspace</p>
            </div>
          </div>

          {invitations.length === 0 ? (
            <div className="empty-state compact-empty">
              <h3>No invitations sent</h3>
              <p>Invite a teammate above to collaborate in this workspace.</p>
            </div>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Invited email</th>
                    <th>Status</th>
                    <th>Expires / Responded</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {invitations.map((inv) => {
                    const effectiveLabel = inv.isExpired
                      ? 'Expired'
                      : inv.status === 'pending'
                        ? 'Pending'
                        : inv.status === 'accepted'
                          ? 'Accepted'
                          : 'Declined'
                    const pillClass =
                      inv.status === 'accepted'
                        ? 'ready'
                        : inv.isExpired || inv.status === 'declined'
                          ? 'reauth'
                          : 'refreshing'
                    return (
                      <tr key={inv.id}>
                        <td>{inv.invitedEmail}</td>
                        <td>
                          <span className={`auth-pill ${pillClass}`}>{effectiveLabel}</span>
                        </td>
                        <td className="muted">
                          {inv.respondedAt
                            ? `Responded ${formatTimestamp(inv.respondedAt)}`
                            : `Expires ${formatTimestamp(inv.expiresAt)}`}
                        </td>
                        <td>
                          {inv.status === 'pending' ? (
                            <button
                              type="button"
                              className="btn secondary"
                              disabled={busyId === inv.id}
                              onClick={() => void handleRevokeInvitation(inv)}
                            >
                              Revoke
                            </button>
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {pendingMemberRemoval && (
        <ConfirmDialog
          title="Remove workspace member?"
          description={`Remove ${pendingMemberRemoval.name} (${pendingMemberRemoval.email}) from "${workspace.name}"? They will lose access to this workspace.`}
          confirmLabel="Remove member"
          busyLabel="Removing..."
          isBusy={busyId === pendingMemberRemoval.userId}
          onCancel={() => setPendingMemberRemoval(null)}
          onConfirm={() => void handleConfirmRemoveMember()}
        />
      )}
    </>
  )
}
