import { FormEvent, useState } from 'react'
import { parsePhoneNumberFromString } from 'libphonenumber-js'
import { ApiError, UserItem, apiClient } from '../api/client'
import { getCountryOptions, validatePhoneForCountry } from '../utils/authValidation'

type ProfileField = 'firstName' | 'lastName' | 'phone'

function getPhoneFormValue(phone?: string): { country: string; number: string } {
  const parsed = phone ? parsePhoneNumberFromString(phone) : undefined
  return {
    country: parsed?.country ?? 'US',
    number: parsed?.formatNational() ?? phone ?? '',
  }
}

export function ProfileSettingsCard({
  user,
  onUpdated,
}: {
  user: UserItem
  onUpdated: (user: UserItem) => void
}) {
  const initialPhone = getPhoneFormValue(user.phone)
  const [firstName, setFirstName] = useState(user.firstName ?? user.name.split(/\s+/)[0] ?? '')
  const [lastName, setLastName] = useState(user.lastName ?? '')
  const [phoneCountry, setPhoneCountry] = useState(initialPhone.country)
  const [phone, setPhone] = useState(initialPhone.number)
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [errors, setErrors] = useState<Partial<Record<ProfileField, string>>>({})
  const [apiError, setApiError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)

  const resetForm = () => {
    const currentPhone = getPhoneFormValue(user.phone)
    setFirstName(user.firstName ?? user.name.split(/\s+/)[0] ?? '')
    setLastName(user.lastName ?? '')
    setPhoneCountry(currentPhone.country)
    setPhone(currentPhone.number)
    setErrors({})
    setApiError(null)
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    setApiError(null)
    setSuccess(null)

    const nextErrors: Partial<Record<ProfileField, string>> = {}
    const trimmedFirstName = firstName.trim()
    const trimmedLastName = lastName.trim()

    if (!trimmedFirstName) {
      nextErrors.firstName = 'First name is required.'
    } else if (trimmedFirstName.length > 60) {
      nextErrors.firstName = 'First name must be at most 60 characters.'
    }

    if (!trimmedLastName) {
      nextErrors.lastName = 'Last name is required.'
    } else if (trimmedLastName.length > 60) {
      nextErrors.lastName = 'Last name must be at most 60 characters.'
    }

    const phoneValidation = validatePhoneForCountry(phone, phoneCountry)
    if (!phoneValidation.ok) {
      nextErrors.phone = phoneValidation.message
    }

    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors)
      return
    }

    setErrors({})
    setSaving(true)
    try {
      const result = await apiClient.updateProfile({
        firstName: trimmedFirstName,
        lastName: trimmedLastName,
        phoneCountry,
        phone: phone.trim(),
      })
      onUpdated(result.user)
      setSuccess('Profile information saved.')
      setEditing(false)
    } catch (error) {
      const message =
        error instanceof ApiError && error.details?.length
          ? error.details.map((detail) => detail.message).join(' ')
          : error instanceof Error
            ? error.message
            : 'Could not update your profile.'
      setApiError(message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="card settings-card profile-settings-card">
      <div className="card-title">
        <div>
          <h3>Profile information</h3>
          <p>Update the name and phone number shown on your account.</p>
        </div>
        {!editing && (
          <button
            type="button"
            className="btn secondary"
            onClick={() => {
              setSuccess(null)
              setApiError(null)
              setEditing(true)
            }}
          >
            Edit profile
          </button>
        )}
      </div>

      {success && (
        <p className="profile-status success" role="status">
          {success}
        </p>
      )}
      {apiError && (
        <p className="profile-status error" role="alert">
          {apiError}
        </p>
      )}

      {editing ? (
        <form className="settings-form profile-settings-form" onSubmit={handleSubmit} noValidate>
          <label>
            First name
            <input
              autoComplete="given-name"
              maxLength={60}
              value={firstName}
              aria-invalid={Boolean(errors.firstName)}
              onChange={(event) => {
                setFirstName(event.target.value)
                setErrors((current) => ({ ...current, firstName: undefined }))
              }}
            />
            {errors.firstName && <small className="field-error">{errors.firstName}</small>}
          </label>
          <label>
            Last name
            <input
              autoComplete="family-name"
              maxLength={60}
              value={lastName}
              aria-invalid={Boolean(errors.lastName)}
              onChange={(event) => {
                setLastName(event.target.value)
                setErrors((current) => ({ ...current, lastName: undefined }))
              }}
            />
            {errors.lastName && <small className="field-error">{errors.lastName}</small>}
          </label>
          <label>
            Phone country
            <select
              value={phoneCountry}
              onChange={(event) => setPhoneCountry(event.target.value)}
            >
              {getCountryOptions().map((option) => (
                <option key={option.code} value={option.code}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Phone number
            <input
              autoComplete="tel-national"
              inputMode="tel"
              maxLength={40}
              value={phone}
              aria-invalid={Boolean(errors.phone)}
              onChange={(event) => {
                setPhone(event.target.value)
                setErrors((current) => ({ ...current, phone: undefined }))
              }}
            />
            {errors.phone && <small className="field-error">{errors.phone}</small>}
          </label>
          <div className="profile-form-footer">
            <span className="field-hint">Email address: {user.email} (not editable here)</span>
            <div className="settings-action-row">
              <button
                type="button"
                className="btn secondary"
                disabled={saving}
                onClick={() => {
                  resetForm()
                  setEditing(false)
                }}
              >
                Cancel
              </button>
              <button type="submit" className="btn primary" disabled={saving}>
                {saving ? 'Saving...' : 'Save changes'}
              </button>
            </div>
          </div>
        </form>
      ) : (
        <div className="account-settings-summary">
          <div>
            <span>Name</span>
            <b>{user.name}</b>
          </div>
          <div>
            <span>Email address</span>
            <b>{user.email}</b>
          </div>
          <div>
            <span>Phone number</span>
            <b>{user.phone || 'Not provided'}</b>
          </div>
        </div>
      )}
    </section>
  )
}
