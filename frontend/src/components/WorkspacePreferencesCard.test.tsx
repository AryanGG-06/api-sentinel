import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { UserItem, WorkspaceItem, apiClient } from '../api/client'
import { WorkspacePreferencesCard } from './WorkspacePreferencesCard'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('WorkspacePreferencesCard', () => {
  it('renames an owned workspace and saves a shared workspace as the default', async () => {
    const user: UserItem = {
      id: 'user-1',
      name: 'Alex Rivera',
      email: 'alex@example.com',
      defaultWorkspaceId: null,
      createdAt: '2026-12-06T00:00:00.000Z',
    }
    const personalWorkspace: WorkspaceItem = {
      id: 'workspace-personal',
      name: 'Personal Workspace',
      type: 'personal',
      role: 'owner',
      isPersonal: true,
      memberCount: 1,
      joinedAt: '2026-12-06T00:00:00.000Z',
      createdAt: '2026-12-06T00:00:00.000Z',
    }
    const sharedWorkspace: WorkspaceItem = {
      ...personalWorkspace,
      id: 'workspace-shared',
      name: 'Platform Team',
      type: 'shared',
      isPersonal: false,
    }
    const renamedWorkspace = { ...personalWorkspace, name: 'My APIs' }
    const renameWorkspace = vi.spyOn(apiClient, 'renameWorkspace').mockResolvedValue({
      workspace: renamedWorkspace,
    })
    const setDefaultWorkspace = vi.spyOn(apiClient, 'setDefaultWorkspace').mockResolvedValue({
      defaultWorkspaceId: sharedWorkspace.id,
    })
    const onWorkspaceRenamed = vi.fn()
    const onDefaultWorkspaceChanged = vi.fn()

    render(
      <WorkspacePreferencesCard
        user={user}
        workspace={personalWorkspace}
        workspaces={[personalWorkspace, sharedWorkspace]}
        onWorkspaceRenamed={onWorkspaceRenamed}
        onDefaultWorkspaceChanged={onDefaultWorkspaceChanged}
      />,
    )

    fireEvent.change(screen.getByLabelText('Name'), { target: { value: '  My APIs  ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }))
    await waitFor(() => {
      expect(renameWorkspace).toHaveBeenCalledWith(personalWorkspace.id, 'My APIs')
    })
    expect(onWorkspaceRenamed).toHaveBeenCalledWith(renamedWorkspace)

    fireEvent.change(screen.getByLabelText('Default workspace'), {
      target: { value: sharedWorkspace.id },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save default' }))
    await waitFor(() => {
      expect(setDefaultWorkspace).toHaveBeenCalledWith(sharedWorkspace.id)
    })
    expect(onDefaultWorkspaceChanged).toHaveBeenCalledWith(sharedWorkspace.id)
  })

  it('does not offer rename controls to a workspace member', () => {
    const memberWorkspace: WorkspaceItem = {
      id: 'workspace-shared',
      name: 'Platform Team',
      type: 'shared',
      role: 'member',
      isPersonal: false,
      memberCount: 2,
      joinedAt: '2026-12-06T00:00:00.000Z',
      createdAt: '2026-12-06T00:00:00.000Z',
    }

    render(
      <WorkspacePreferencesCard
        user={{
          id: 'user-1',
          name: 'Alex Rivera',
          email: 'alex@example.com',
          createdAt: '2026-12-06T00:00:00.000Z',
        }}
        workspace={memberWorkspace}
        workspaces={[memberWorkspace]}
        onWorkspaceRenamed={vi.fn()}
        onDefaultWorkspaceChanged={vi.fn()}
      />,
    )

    expect(screen.queryByRole('button', { name: 'Rename' })).not.toBeInTheDocument()
    expect(screen.getByText('Only a workspace owner can rename this workspace.')).toBeInTheDocument()
  })

  it('allows workspace owners to toggle on-demand AI failure analysis preference', async () => {
    const workspace: WorkspaceItem = {
      id: 'workspace-personal',
      name: 'Personal Workspace',
      type: 'personal',
      role: 'owner',
      isPersonal: true,
      aiAnalysisEnabled: true,
      memberCount: 1,
      joinedAt: '2026-12-06T00:00:00.000Z',
      createdAt: '2026-12-06T00:00:00.000Z',
    }
    const updatedWorkspace = { ...workspace, aiAnalysisEnabled: false }
    const updatePrefs = vi
      .spyOn(apiClient, 'updateWorkspacePreferences')
      .mockResolvedValue({ workspace: updatedWorkspace })
    const onWorkspaceRenamed = vi.fn()
    const onAiStatusChanged = vi.fn()

    render(
      <WorkspacePreferencesCard
        user={{
          id: 'user-1',
          name: 'Alex Rivera',
          email: 'alex@example.com',
          createdAt: '2026-12-06T00:00:00.000Z',
        }}
        workspace={workspace}
        workspaces={[workspace]}
        onWorkspaceRenamed={onWorkspaceRenamed}
        onDefaultWorkspaceChanged={vi.fn()}
        aiStatus={{
          available: true,
          serverEnabled: true,
          configured: true,
          workspaceEnabled: true,
          model: 'gemini-3.5-flash-lite',
          includeResponseBody: false,
          reason: null,
        }}
        onAiStatusChanged={onAiStatusChanged}
      />,
    )

    const toggle = screen.getByRole('checkbox', {
      name: 'Allow on-demand AI failure analysis in this workspace',
    })
    expect(toggle).toBeChecked()
    fireEvent.click(toggle)

    await waitFor(() => {
      expect(updatePrefs).toHaveBeenCalledWith(workspace.id, { aiAnalysisEnabled: false })
    })
    expect(onWorkspaceRenamed).toHaveBeenCalledWith(updatedWorkspace)
    expect(onAiStatusChanged).toHaveBeenCalled()
  })
})
