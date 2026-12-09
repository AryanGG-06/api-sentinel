import {
  CountryCode,
  getCountries,
  getCountryCallingCode,
  isSupportedCountry,
  parsePhoneNumberFromString,
} from 'libphonenumber-js'

export const PASSWORD_MIN_LENGTH = 8
export const PASSWORD_MAX_LENGTH = 128

export type RegisterField =
  | 'firstName'
  | 'lastName'
  | 'email'
  | 'phoneCountry'
  | 'phone'
  | 'password'
  | 'confirmPassword'

export type LoginField = 'email' | 'password'

export interface CountryOption {
  code: CountryCode
  name: string
  callingCode: string
  label: string
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

let cachedCountryOptions: CountryOption[] | null = null

export function getCountryOptions(): CountryOption[] {
  if (cachedCountryOptions) return cachedCountryOptions

  let displayNames: Intl.DisplayNames | null = null
  try {
    displayNames = new Intl.DisplayNames(['en'], { type: 'region' })
  } catch {
    displayNames = null
  }

  const options = getCountries().map((code) => {
    const name = displayNames?.of(code) || code
    const callingCode = getCountryCallingCode(code)
    return {
      code,
      name,
      callingCode,
      label: `${name} (+${callingCode})`,
    }
  })

  options.sort((a, b) => a.name.localeCompare(b.name))
  cachedCountryOptions = options
  return options
}

export function validatePhoneForCountry(
  phoneRaw: string,
  countryRaw: string,
): { ok: true; e164: string; country: CountryCode } | { ok: false; message: string } {
  const countryUpper = countryRaw.trim().toUpperCase()
  if (!isSupportedCountry(countryUpper)) {
    return { ok: false, message: 'Select a valid country for your phone number.' }
  }

  const trimmed = phoneRaw.trim()
  if (!trimmed) {
    return { ok: false, message: 'Phone number is required.' }
  }
  if (trimmed.length > 40) {
    return { ok: false, message: 'Phone number is too long.' }
  }

  const parsed = parsePhoneNumberFromString(trimmed, countryUpper)
  if (!parsed || !parsed.isValid()) {
    return { ok: false, message: `Enter a valid phone number for ${countryUpper}.` }
  }

  if (parsed.country && parsed.country !== countryUpper) {
    return {
      ok: false,
      message: `Phone number does not match the selected country (${countryUpper}).`,
    }
  }

  return {
    ok: true,
    e164: parsed.number,
    country: countryUpper,
  }
}

export function validateRegisterForm(values: {
  firstName: string
  lastName: string
  email: string
  phoneCountry: string
  phone: string
  password: string
  confirmPassword: string
}): { valid: boolean; errors: Partial<Record<RegisterField, string>> } {
  const errors: Partial<Record<RegisterField, string>> = {}

  const firstName = values.firstName.trim()
  const lastName = values.lastName.trim()
  const email = values.email.trim().toLowerCase()

  if (!firstName) {
    errors.firstName = 'First name is required.'
  } else if (firstName.length > 60) {
    errors.firstName = 'First name must be at most 60 characters.'
  }

  if (!lastName) {
    errors.lastName = 'Last name is required.'
  } else if (lastName.length > 60) {
    errors.lastName = 'Last name must be at most 60 characters.'
  }

  if (!email) {
    errors.email = 'Email address is required.'
  } else if (email.length > 320 || !EMAIL_PATTERN.test(email)) {
    errors.email = 'Enter a valid email address.'
  }

  const phoneCheck = validatePhoneForCountry(values.phone, values.phoneCountry)
  if (!phoneCheck.ok) {
    errors.phone = phoneCheck.message
  }

  // Passwords are validated without trimming or modifying characters.
  if (values.password.length < PASSWORD_MIN_LENGTH) {
    errors.password = `Password must be at least ${PASSWORD_MIN_LENGTH} characters.`
  } else if (values.password.length > PASSWORD_MAX_LENGTH) {
    errors.password = `Password must be at most ${PASSWORD_MAX_LENGTH} characters.`
  }

  if (!values.confirmPassword) {
    errors.confirmPassword = 'Confirm your password.'
  } else if (values.password !== values.confirmPassword) {
    errors.confirmPassword = 'Passwords do not match.'
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
  }
}

export function validateLoginForm(values: {
  email: string
  password: string
}): { valid: boolean; errors: Partial<Record<LoginField, string>> } {
  const errors: Partial<Record<LoginField, string>> = {}
  const email = values.email.trim().toLowerCase()

  if (!email) {
    errors.email = 'Email address is required.'
  } else if (email.length > 320 || !EMAIL_PATTERN.test(email)) {
    errors.email = 'Enter a valid email address.'
  }

  // Do not trim passwords.
  if (!values.password) {
    errors.password = 'Password is required.'
  } else if (values.password.length > PASSWORD_MAX_LENGTH) {
    errors.password = `Password must be at most ${PASSWORD_MAX_LENGTH} characters.`
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
  }
}
