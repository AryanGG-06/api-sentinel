import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConfirmDialog } from './ConfirmDialog'

afterEach(cleanup)

describe('ConfirmDialog', () => {
  it('renders an in-app confirmation and invokes the selected action', () => {
    const onCancel = vi.fn()
    const onConfirm = vi.fn()

    render(
      <ConfirmDialog
        title="Delete API endpoint?"
        description="This action cannot be undone."
        confirmLabel="Delete endpoint"
        busyLabel="Deleting..."
        isBusy={false}
        onCancel={onCancel}
        onConfirm={onConfirm}
      />,
    )

    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
    expect(screen.getByText('This action cannot be undone.')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onCancel).toHaveBeenCalledOnce()

    fireEvent.click(screen.getByRole('button', { name: 'Delete endpoint' }))
    expect(onConfirm).toHaveBeenCalledOnce()
  })

  it('disables dismissal while the action is in progress', () => {
    const onCancel = vi.fn()

    render(
      <ConfirmDialog
        title="Remove workspace member?"
        description="The member will lose access."
        confirmLabel="Remove member"
        busyLabel="Removing..."
        isBusy
        onCancel={onCancel}
        onConfirm={vi.fn()}
      />,
    )

    expect(screen.getByRole('button', { name: 'Removing...' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onCancel).not.toHaveBeenCalled()
  })
})
