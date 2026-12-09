import { FormEvent, useEffect, useState } from 'react'
import { AiStatusItem, ApiError, UserItem, WorkspaceItem, apiClient } from '../api/client'

interface WorkspacePreferencesCardProps {
  user: UserItem
  workspace: WorkspaceItem
  workspaces: WorkspaceItem[]
  onWorkspaceRenamed: (workspace: WorkspaceItem) => void
  onDefaultWorkspaceChanged: (workspaceId: string | null) => void
  aiStatus?: AiStatusItem | null
  onAiStatusChanged?: () => void
}

function getErrorMessage(error: unknown): string {
  if (error instanceof ApiError && error.details?.length) {
    return error.details.map((detail) => detail.message).join(' ')
  }
  return error instanceof Error ? error.message : 'Something went wrong.'
}

export function WorkspacePreferencesCard({
  user,
  workspace,
  workspaces,
  onWorkspaceRenamed,
  onDefaultWorkspaceChanged,
  aiStatus = null,
  onAiStatusChanged,
}: WorkspacePreferencesCardProps) {
  const [name, setName] = useState(workspace.name)
  const [defaultWorkspaceId, setDefaultWorkspaceId] = useState(user.defaultWorkspaceId ?? '')
  const [aiAnalysisEnabled, setAiAnalysisEnabled] = useState(workspace.aiAnalysisEnabled !== false)
  const [savingName, setSavingName] = useState(false)
  const [savingDefault, setSavingDefault] = useState(false)
  const [savingAi, setSavingAi] = useState(false)
  const [nameError, setNameError] = useState<string | null>(null)
  const [defaultError, setDefaultError] = useState<string | null>(null)
  const [aiError, setAiError] = useState<string | null>(null)
  const [nameNotice, setNameNotice] = useState<string | null>(null)
  const [defaultNotice, setDefaultNotice] = useState<string | null>(null)
  const [aiNotice, setAiNotice] = useState<string | null>(null)

  useEffect(() => {
    setName(workspace.name)
  }, [workspace.id, workspace.name])

  useEffect(() => {
    setAiAnalysisEnabled(workspace.aiAnalysisEnabled !== false)
  }, [workspace.id, workspace.aiAnalysisEnabled])

  useEffect(() => {
    setDefaultWorkspaceId(user.defaultWorkspaceId ?? '')
  }, [user.defaultWorkspaceId])

  const handleRename = async (event: FormEvent) => {
    event.preventDefault()
    setNameError(null)
    setNameNotice(null)
    const trimmedName = name.trim()

    if (!trimmedName) {
      setNameError('Workspace name is required.')
      return
    }
    if (trimmedName.length > 120) {
      setNameError('Workspace name must be at most 120 characters.')
      return
    }
    if (trimmedName === workspace.name) {
      setNameNotice('Workspace name is unchanged.')
      return
    }

    setSavingName(true)
    try {
      const result = await apiClient.renameWorkspace(workspace.id, trimmedName)
      onWorkspaceRenamed(result.workspace)
      setName(result.workspace.name)
      setNameNotice('Workspace renamed.')
    } catch (error) {
      setNameError(getErrorMessage(error))
    } finally {
      setSavingName(false)
    }
  }

  const handleSaveDefault = async () => {
    setDefaultError(null)
    setDefaultNotice(null)
    const selectedId = defaultWorkspaceId || null

    if (selectedId === (user.defaultWorkspaceId ?? null)) {
      setDefaultNotice('Default workspace is unchanged.')
      return
    }

    setSavingDefault(true)
    try {
      const result = await apiClient.setDefaultWorkspace(selectedId)
      onDefaultWorkspaceChanged(result.defaultWorkspaceId)
      setDefaultNotice(
        result.defaultWorkspaceId
          ? 'Default workspace saved for future sign-ins.'
          : 'Default workspace cleared.',
      )
    } catch (error) {
      setDefaultError(getErrorMessage(error))
    } finally {
      setSavingDefault(false)
    }
  }

  const handleToggleAiAnalysis = async (nextEnabled: boolean) => {
    setAiError(null)
    setAiNotice(null)
    setSavingAi(true)
    try {
      const result = await apiClient.updateWorkspacePreferences(workspace.id, {
        aiAnalysisEnabled: nextEnabled,
      })
      setAiAnalysisEnabled(result.workspace.aiAnalysisEnabled !== false)
      onWorkspaceRenamed(result.workspace)
      onAiStatusChanged?.()
      setAiNotice(
        nextEnabled
          ? 'On-demand AI failure analysis enabled for this workspace.'
          : 'AI failure analysis disabled for this workspace.',
      )
    } catch (error) {
      setAiError(getErrorMessage(error))
    } finally {
      setSavingAi(false)
    }
  }

  return (
    <section className="card settings-card workspace-preferences-card">
      <div className="card-title">
        <div>
          <h3>Workspace preferences</h3>
          <p>Rename the active workspace and choose where future sign-ins open.</p>
        </div>
      </div>

      <div className="workspace-preference-section">
        <h4>Workspace name</h4>
        <p>
          Editing: <b>{workspace.name}</b> ({workspace.type === 'personal' ? 'Personal' : 'Shared'})
        </p>
        {workspace.role === 'owner' ? (
          <form className="workspace-rename-form" onSubmit={handleRename}>
            <label htmlFor="workspace-name">Name</label>
            <div className="workspace-preference-control">
              <input
                id="workspace-name"
                maxLength={120}
                value={name}
                onChange={(event) => setName(event.target.value)}
                aria-invalid={Boolean(nameError)}
              />
              <button type="submit" className="btn secondary" disabled={savingName}>
                {savingName ? 'Saving...' : 'Rename'}
              </button>
            </div>
            {nameError && <p className="profile-status error" role="alert">{nameError}</p>}
            {nameNotice && <p className="profile-status success" role="status">{nameNotice}</p>}
          </form>
        ) : (
          <p className="field-hint">
            Only a workspace owner can rename this workspace.
          </p>
        )}
      </div>

      <div className="workspace-preference-section">
        <h4>Default workspace</h4>
        <p>The selected workspace opens automatically on your next sign-in.</p>
        {defaultError && <p className="profile-status error" role="alert">{defaultError}</p>}
        {defaultNotice && <p className="profile-status success" role="status">{defaultNotice}</p>}
        <div className="workspace-preference-control">
          <label className="sr-only" htmlFor="default-workspace">
            Default workspace
          </label>
          <select
            id="default-workspace"
            value={defaultWorkspaceId}
            onChange={(event) => setDefaultWorkspaceId(event.target.value)}
          >
            <option value="">No default workspace</option>
            {workspaces.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name} ({item.type === 'personal' ? 'Personal' : 'Shared'})
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn secondary"
            disabled={savingDefault}
            onClick={() => void handleSaveDefault()}
          >
            {savingDefault ? 'Saving...' : 'Save default'}
          </button>
        </div>
      </div>

      <div className="workspace-preference-section">
        <h4>AI failure analysis (Gemini)</h4>
        <p>
          Optional on-demand failure triage using sanitized check metadata. It never alters
          deterministic health classification or runs automatically. When enabled by the server,
          a bounded sanitized text/JSON response excerpt from a failed check may be sent only when
          you request analysis.
        </p>
        {aiStatus && !aiStatus.serverEnabled && (
          <p className="field-hint">
            Server status: Disabled by server configuration (<code>GEMINI_ENABLED=false</code>).
          </p>
        )}
        {aiStatus && aiStatus.serverEnabled && !aiStatus.configured && (
          <p className="field-hint">
            Server status: Waiting for server <code>GEMINI_API_KEY</code> configuration.
          </p>
        )}
        {aiError && <p className="profile-status error" role="alert">{aiError}</p>}
        {aiNotice && <p className="profile-status success" role="status">{aiNotice}</p>}
        {workspace.role === 'owner' ? (
          <label className="checkbox-label workspace-ai-toggle">
            <input
              type="checkbox"
              checked={aiAnalysisEnabled}
              disabled={savingAi}
              onChange={(event) => void handleToggleAiAnalysis(event.target.checked)}
            />
            <span>Allow on-demand AI failure analysis in this workspace</span>
          </label>
        ) : (
          <p className="field-hint">
            {aiAnalysisEnabled
              ? 'On-demand AI failure analysis is enabled by the workspace owner.'
              : 'AI failure analysis is disabled by the workspace owner.'}
          </p>
        )}
      </div>
    </section>
  )
}
