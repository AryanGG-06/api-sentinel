import {
  CountryCode,
  isSupportedCountry,
  parsePhoneNumberFromString,
} from 'libphonenumber-js'
import { z } from 'zod'

export const PASSWORD_MIN_LENGTH = 8
export const PASSWORD_MAX_LENGTH = 128

export function validateAndNormalizePhone(
  phoneRaw: string,
  phoneCountryRaw: string,
): { ok: true; e164: string; country: CountryCode } | { ok: false; message: string } {
  const countryUpper = phoneCountryRaw.trim().toUpperCase()
  if (!isSupportedCountry(countryUpper)) {
    return { ok: false, message: 'Select a valid country for your phone number' }
  }

  const trimmedPhone = phoneRaw.trim()
  if (!trimmedPhone) {
    return { ok: false, message: 'Phone number is required' }
  }

  const parsed = parsePhoneNumberFromString(trimmedPhone, countryUpper)
  if (!parsed || !parsed.isValid()) {
    return {
      ok: false,
      message: `Enter a valid phone number for ${countryUpper}`,
    }
  }

  if (parsed.country && parsed.country !== countryUpper) {
    return {
      ok: false,
      message: `Phone number does not match the selected country (${countryUpper})`,
    }
  }

  return {
    ok: true,
    e164: parsed.number,
    country: countryUpper,
  }
}

export const registerSchema = z
  .object({
    firstName: z
      .string()
      .trim()
      .min(1, 'First name is required')
      .max(60, 'First name must be at most 60 characters'),
    lastName: z
      .string()
      .trim()
      .min(1, 'Last name is required')
      .max(60, 'Last name must be at most 60 characters'),
    email: z
      .string()
      .trim()
      .toLowerCase()
      .min(1, 'Email address is required')
      .email('Enter a valid email address')
      .max(320, 'Email address must be at most 320 characters'),
    phoneCountry: z
      .string()
      .trim()
      .min(2, 'Select a country')
      .max(3, 'Select a valid country'),
    phone: z
      .string()
      .trim()
      .min(1, 'Phone number is required')
      .max(40, 'Phone number is too long'),
    // Passwords must never be trimmed or otherwise modified.
    password: z
      .string()
      .min(PASSWORD_MIN_LENGTH, `Password must be at least ${PASSWORD_MIN_LENGTH} characters`)
      .max(PASSWORD_MAX_LENGTH, `Password must be at most ${PASSWORD_MAX_LENGTH} characters`),
    confirmPassword: z.string().min(1, 'Confirm your password'),
  })
  .superRefine((data, ctx) => {
    const countryUpper = data.phoneCountry.toUpperCase()
    if (!isSupportedCountry(countryUpper)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['phoneCountry'],
        message: 'Select a valid country',
      })
    } else {
      const phoneResult = validateAndNormalizePhone(data.phone, countryUpper)
      if (!phoneResult.ok) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['phone'],
          message: phoneResult.message,
        })
      }
    }

    if (data.password !== data.confirmPassword) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['confirmPassword'],
        message: 'Passwords do not match',
      })
    }
  })
  .transform((data) => {
    const phoneResult = validateAndNormalizePhone(data.phone, data.phoneCountry)
    if (!phoneResult.ok) {
      throw new Error(phoneResult.message)
    }
    return {
      firstName: data.firstName,
      lastName: data.lastName,
      email: data.email,
      phone: phoneResult.e164,
      password: data.password,
    }
  })

export const loginSchema = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .min(1, 'Email address is required')
    .email('Enter a valid email address')
    .max(320, 'Email address must be at most 320 characters'),
  // Passwords must never be trimmed or otherwise modified.
  password: z
    .string()
    .min(1, 'Password is required')
    .max(PASSWORD_MAX_LENGTH, `Password must be at most ${PASSWORD_MAX_LENGTH} characters`),
})

export const updateProfileSchema = z
  .object({
    firstName: z
      .string()
      .trim()
      .min(1, 'First name is required')
      .max(60, 'First name must be at most 60 characters'),
    lastName: z
      .string()
      .trim()
      .min(1, 'Last name is required')
      .max(60, 'Last name must be at most 60 characters'),
    phoneCountry: z
      .string()
      .trim()
      .min(2, 'Select a country')
      .max(3, 'Select a valid country'),
    phone: z
      .string()
      .trim()
      .min(1, 'Phone number is required')
      .max(40, 'Phone number is too long'),
  })
  .superRefine((data, ctx) => {
    const countryUpper = data.phoneCountry.toUpperCase()
    if (!isSupportedCountry(countryUpper)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['phoneCountry'],
        message: 'Select a valid country',
      })
      return
    }

    const phoneResult = validateAndNormalizePhone(data.phone, countryUpper)
    if (!phoneResult.ok) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['phone'],
        message: phoneResult.message,
      })
    }
  })
  .transform((data) => {
    const phoneResult = validateAndNormalizePhone(data.phone, data.phoneCountry)
    if (!phoneResult.ok) {
      throw new Error(phoneResult.message)
    }
    return {
      firstName: data.firstName,
      lastName: data.lastName,
      phone: phoneResult.e164,
    }
  })

export type UpdateProfileInput = z.infer<typeof updateProfileSchema>

export const createWorkspaceSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Workspace name is required')
    .max(120, 'Workspace name must be at most 120 characters'),
})

export const updateWorkspacePreferencesSchema = z.object({
  aiAnalysisEnabled: z.boolean(),
})

export const setDefaultWorkspaceSchema = z.object({
  workspaceId: z.string().trim().nullable(),
})

export const selectWorkspaceSchema = z.object({
  workspaceId: z.string().trim().min(1).nullable(),
})

export const createInvitationSchema = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .email('Enter a valid email address')
    .max(320, 'Email is too long'),
})

export type RegisterInput = z.infer<typeof registerSchema>
export type LoginInput = z.infer<typeof loginSchema>
export type CreateWorkspaceInput = z.infer<typeof createWorkspaceSchema>
export type CreateInvitationInput = z.infer<typeof createInvitationSchema>
