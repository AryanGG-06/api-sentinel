import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { UserItem, apiClient } from '../api/client'
import { ProfileSettingsCard } from './ProfileSettingsCard'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('ProfileSettingsCard', () => {
  it('updates the account name and normalized phone number', async () => {
    const user: UserItem = {
      id: 'user-1',
      firstName: 'Alex',
      lastName: 'Rivera',
      name: 'Alex Rivera',
      email: 'alex@example.com',
      phone: '+14155552671',
      createdAt: '2026-12-06T00:00:00.000Z',
    }
    const updatedUser = {
      ...user,
      firstName: 'Alexandra',
      lastName: 'Morgan',
      name: 'Alexandra Morgan',
      phone: '+442079460958',
    }
    const updateProfile = vi.spyOn(apiClient, 'updateProfile').mockResolvedValue({
      user: updatedUser,
    })
    const onUpdated = vi.fn()

    render(<ProfileSettingsCard user={user} onUpdated={onUpdated} />)

    fireEvent.click(screen.getByRole('button', { name: 'Edit profile' }))
    fireEvent.change(screen.getByLabelText('First name'), { target: { value: 'Alexandra' } })
    fireEvent.change(screen.getByLabelText('Last name'), { target: { value: 'Morgan' } })
    fireEvent.change(screen.getByLabelText('Phone country'), { target: { value: 'GB' } })
    fireEvent.change(screen.getByLabelText('Phone number'), {
      target: { value: '020 7946 0958' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() => {
      expect(updateProfile).toHaveBeenCalledWith({
        firstName: 'Alexandra',
        lastName: 'Morgan',
        phoneCountry: 'GB',
        phone: '020 7946 0958',
      })
    })
    expect(onUpdated).toHaveBeenCalledWith(updatedUser)
    expect(await screen.findByText('Profile information saved.')).toBeInTheDocument()
  })
})
