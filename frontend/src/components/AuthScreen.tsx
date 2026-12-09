import { FormEvent, useMemo, useState } from 'react'
import { ApiError, AuthSessionPayload, apiClient } from '../api/client'
import {
  LoginField,
  PASSWORD_MIN_LENGTH,
  RegisterField,
  getCountryOptions,
  validateLoginForm,
  validateRegisterForm,
} from '../utils/authValidation'

interface AuthScreenProps {
  onAuthenticated: (session: AuthSessionPayload) => void
  inviteTokenPresent: boolean
  sessionNotice?: string | null
}

function EyeIcon({ open }: { open: boolean }) {
  if (open) {
    return (
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M17.94 17.94A10.94 10.94 0 0112 20c-7 0-11-8-11-8a21.77 21.77 0 015.06-5.94" />
        <path d="M9.9 4.24A10.94 10.94 0 0112 4c7 0 11 8 11 8a21.8 21.8 0 01-3.17 4.49" />
        <path d="M1 1l22 22" />
      </svg>
    )
  }

  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  )
}

export function AuthScreen({
  onAuthenticated,
  inviteTokenPresent,
  sessionNotice,
}: AuthScreenProps) {
  const [mode, setMode] = useState<'login' | 'register'>('login')

  // Sign in state
  const [loginEmail, setLoginEmail] = useState('')
  const [loginPassword, setLoginPassword] = useState('')
  const [showLoginPassword, setShowLoginPassword] = useState(false)
  const [loginErrors, setLoginErrors] = useState<Partial<Record<LoginField, string>>>({})

  // Create account state
  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  const [registerEmail, setRegisterEmail] = useState('')
  const [phoneCountry, setPhoneCountry] = useState('US')
  const [phone, setPhone] = useState('')
  const [registerPassword, setRegisterPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showRegisterPassword, setShowRegisterPassword] = useState(false)
  const [showConfirmPassword, setShowConfirmPassword] = useState(false)
  const [registerErrors, setRegisterErrors] = useState<Partial<Record<RegisterField, string>>>({})

  const [submitting, setSubmitting] = useState(false)
  const [apiError, setApiError] = useState<string | null>(null)
  const [successMessage, setSuccessMessage] = useState<string | null>(null)

  const countryOptions = useMemo(() => getCountryOptions(), [])

  const switchMode = (nextMode: 'login' | 'register') => {
    setMode(nextMode)
    setApiError(null)
    setSuccessMessage(null)
    setLoginErrors({})
    setRegisterErrors({})
  }

  const clearLoginError = (field: LoginField) => {
    if (loginErrors[field]) {
      setLoginErrors((prev) => {
        const next = { ...prev }
        delete next[field]
        return next
      })
    }
  }

  const clearRegisterError = (field: RegisterField) => {
    if (registerErrors[field]) {
      setRegisterErrors((prev) => {
        const next = { ...prev }
        delete next[field]
        return next
      })
    }
  }

  const handleLoginSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setApiError(null)
    setSuccessMessage(null)

    const validation = validateLoginForm({
      email: loginEmail,
      password: loginPassword,
    })
    if (!validation.valid) {
      setLoginErrors(validation.errors)
      return
    }
    setLoginErrors({})

    setSubmitting(true)
    try {
      const session = await apiClient.login({
        email: loginEmail.trim().toLowerCase(),
        password: loginPassword,
      })
      setSuccessMessage('Signed in. Loading your workspaces...')
      setLoginPassword('')
      onAuthenticated(session)
    } catch (err) {
      if (err instanceof ApiError && err.details && err.details.length > 0) {
        const mapped: Partial<Record<LoginField, string>> = {}
        for (const detail of err.details) {
          if (detail.path === 'email' || detail.path === 'password') {
            mapped[detail.path] = detail.message
          }
        }
        setLoginErrors(mapped)
        setApiError(err.details.map((d) => d.message).join(' '))
      } else {
        setApiError(err instanceof Error ? err.message : 'Unable to sign in.')
      }
    } finally {
      setSubmitting(false)
    }
  }

  const handleRegisterSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setApiError(null)
    setSuccessMessage(null)

    const validation = validateRegisterForm({
      firstName,
      lastName,
      email: registerEmail,
      phoneCountry,
      phone,
      password: registerPassword,
      confirmPassword,
    })
    if (!validation.valid) {
      setRegisterErrors(validation.errors)
      return
    }
    setRegisterErrors({})

    setSubmitting(true)
    try {
      const session = await apiClient.register({
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        email: registerEmail.trim().toLowerCase(),
        phoneCountry,
        phone: phone.trim(),
        password: registerPassword,
        confirmPassword,
      })
      setSuccessMessage('Account created. Opening workspace chooser...')
      setRegisterPassword('')
      setConfirmPassword('')
      onAuthenticated(session)
    } catch (err) {
      if (err instanceof ApiError && err.details && err.details.length > 0) {
        const mapped: Partial<Record<RegisterField, string>> = {}
        const validFields = new Set<RegisterField>([
          'firstName',
          'lastName',
          'email',
          'phoneCountry',
          'phone',
          'password',
          'confirmPassword',
        ])
        for (const detail of err.details) {
          if (validFields.has(detail.path as RegisterField)) {
            mapped[detail.path as RegisterField] = detail.message
          }
        }
        setRegisterErrors(mapped)
        setApiError(err.details.map((d) => d.message).join(' '))
      } else {
        setApiError(err instanceof Error ? err.message : 'Unable to create account.')
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="auth-split-page">
      <div className="auth-orb one" aria-hidden="true" />
      <div className="auth-orb two" aria-hidden="true" />

      <section className="auth-brand-panel" aria-label="API Sentinel overview">
        <div className="auth-brand-inner">
          <div className="auth-brand-top">
            <div className="logo">
              <span className="logo-mark">
                <span />
              </span>
              <span>
                API <b>Sentinel</b>
              </span>
            </div>
            <span className="eyebrow">
              <span />
              Real-time API Reliability
            </span>
          </div>

          <div className="auth-brand-copy">
            <h1>
              Monitor every API endpoint with <em>workspace isolation</em>.
            </h1>
            <p className="auth-brand-tagline">
              Scheduled health checks, response latency analytics, and automated incident tracking
              built for individual engineers and collaborating teams.
            </p>
          </div>

          <div className="auth-preview-card card" aria-hidden="true">
            <div className="auth-preview-head">
              <div>
                <strong>Live Monitor Telemetry</strong>
                <small>Background BullMQ worker schedule</small>
              </div>
              <span className="status operational">
                <i />
                Operational
              </span>
            </div>
            <div className="auth-preview-rows">
              <div className="auth-preview-row">
                <code className="method get">GET</code>
                <span>/v1/payments/health</span>
                <b>84 ms</b>
              </div>
              <div className="auth-preview-row">
                <code className="method post">POST</code>
                <span>/v1/oauth/token</span>
                <b>112 ms</b>
              </div>
              <div className="auth-preview-row">
                <code className="method get">GET</code>
                <span>/v1/orders/status</span>
                <b>96 ms</b>
              </div>
            </div>
            <div className="auth-preview-metrics">
              <div>
                <span>Uptime (24h)</span>
                <b>99.98%</b>
              </div>
              <div>
                <span>P95 Latency</span>
                <b>118 ms</b>
              </div>
              <div>
                <span>Open Incidents</span>
                <b>0</b>
              </div>
            </div>
          </div>

          <ul className="auth-highlights">
            <li>
              <span className="highlight-dot" aria-hidden="true" />
              Dedicated personal workspace provisioned automatically per account
            </li>
            <li>
              <span className="highlight-dot" aria-hidden="true" />
              SSRF-guarded HTTP checks with AES-256-GCM encrypted headers
            </li>
            <li>
              <span className="highlight-dot" aria-hidden="true" />
              Explicit email-verified workspace invitations for team collaboration
            </li>
          </ul>
        </div>
      </section>

      <main className="auth-form-panel">
        <div className="card auth-panel-card">
          <div className="auth-mode-tabs" role="tablist" aria-label="Authentication mode">
            <button
              type="button"
              role="tab"
              id="tab-signin"
              aria-selected={mode === 'login'}
              className={mode === 'login' ? 'active' : ''}
              onClick={() => switchMode('login')}
            >
              Sign in
            </button>
            <button
              type="button"
              role="tab"
              id="tab-register"
              aria-selected={mode === 'register'}
              className={mode === 'register' ? 'active' : ''}
              onClick={() => switchMode('register')}
            >
              Create account
            </button>
          </div>

          <div className="auth-panel-heading">
            <h1>{mode === 'login' ? 'Sign in to API Sentinel' : 'Create your account'}</h1>
            <p>
              {mode === 'login'
                ? 'Access your personal workspace and any team workspaces you have joined.'
                : 'Your personal monitoring workspace is created automatically with your account.'}
            </p>
          </div>

          {inviteTokenPresent && (
            <div className="modal-alert info auth-inline-alert" role="status">
              You opened a workspace invitation link. Sign in or create an account with the invited
              email address to accept or decline it.
            </div>
          )}

          {sessionNotice && (
            <div className="modal-alert info auth-inline-alert" role="status">
              {sessionNotice}
            </div>
          )}

          {successMessage && (
            <div className="modal-alert success auth-inline-alert" role="status">
              {successMessage}
            </div>
          )}

          {apiError && (
            <div className="modal-alert error auth-inline-alert" role="alert">
              {apiError}
            </div>
          )}

          {mode === 'login' ? (
            <form
              className="auth-fields-form"
              onSubmit={handleLoginSubmit}
              noValidate
              aria-labelledby="tab-signin"
            >
              <div className="field-group">
                <label htmlFor="login-email">Email address</label>
                <input
                  id="login-email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  placeholder="you@company.com"
                  value={loginEmail}
                  aria-required="true"
                  aria-invalid={Boolean(loginErrors.email)}
                  aria-describedby={loginErrors.email ? 'login-email-error' : undefined}
                  onChange={(e) => {
                    setLoginEmail(e.target.value)
                    clearLoginError('email')
                  }}
                />
                {loginErrors.email && (
                  <p id="login-email-error" className="field-error" role="alert">
                    {loginErrors.email}
                  </p>
                )}
              </div>

              <div className="field-group">
                <label htmlFor="login-password">Password</label>
                <div className="password-input-wrap">
                  <input
                    id="login-password"
                    name="password"
                    type={showLoginPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    placeholder="Enter your password"
                    value={loginPassword}
                    aria-required="true"
                    aria-invalid={Boolean(loginErrors.password)}
                    aria-describedby={loginErrors.password ? 'login-password-error' : undefined}
                    onChange={(e) => {
                      setLoginPassword(e.target.value)
                      clearLoginError('password')
                    }}
                  />
                  <button
                    type="button"
                    className="password-toggle"
                    aria-label={showLoginPassword ? 'Hide password' : 'Show password'}
                    aria-pressed={showLoginPassword}
                    onClick={() => setShowLoginPassword((prev) => !prev)}
                  >
                    <EyeIcon open={showLoginPassword} />
                  </button>
                </div>
                {loginErrors.password && (
                  <p id="login-password-error" className="field-error" role="alert">
                    {loginErrors.password}
                  </p>
                )}
              </div>

              <button type="submit" className="btn primary auth-submit-btn" disabled={submitting}>
                {submitting ? 'Signing in...' : 'Sign in'}
              </button>
            </form>
          ) : (
            <form
              className="auth-fields-form"
              onSubmit={handleRegisterSubmit}
              noValidate
              aria-labelledby="tab-register"
            >
              <div className="name-row">
                <div className="field-group">
                  <label htmlFor="register-first-name">First name</label>
                  <input
                    id="register-first-name"
                    name="firstName"
                    type="text"
                    autoComplete="given-name"
                    placeholder="Alex"
                    value={firstName}
                    aria-required="true"
                    aria-invalid={Boolean(registerErrors.firstName)}
                    aria-describedby={
                      registerErrors.firstName ? 'register-first-name-error' : undefined
                    }
                    onChange={(e) => {
                      setFirstName(e.target.value)
                      clearRegisterError('firstName')
                    }}
                  />
                  {registerErrors.firstName && (
                    <p id="register-first-name-error" className="field-error" role="alert">
                      {registerErrors.firstName}
                    </p>
                  )}
                </div>

                <div className="field-group">
                  <label htmlFor="register-last-name">Last name</label>
                  <input
                    id="register-last-name"
                    name="lastName"
                    type="text"
                    autoComplete="family-name"
                    placeholder="Rivera"
                    value={lastName}
                    aria-required="true"
                    aria-invalid={Boolean(registerErrors.lastName)}
                    aria-describedby={
                      registerErrors.lastName ? 'register-last-name-error' : undefined
                    }
                    onChange={(e) => {
                      setLastName(e.target.value)
                      clearRegisterError('lastName')
                    }}
                  />
                  {registerErrors.lastName && (
                    <p id="register-last-name-error" className="field-error" role="alert">
                      {registerErrors.lastName}
                    </p>
                  )}
                </div>
              </div>

              <div className="field-group">
                <label htmlFor="register-email">Email address</label>
                <input
                  id="register-email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  placeholder="you@company.com"
                  value={registerEmail}
                  aria-required="true"
                  aria-invalid={Boolean(registerErrors.email)}
                  aria-describedby={registerErrors.email ? 'register-email-error' : undefined}
                  onChange={(e) => {
                    setRegisterEmail(e.target.value)
                    clearRegisterError('email')
                  }}
                />
                {registerErrors.email && (
                  <p id="register-email-error" className="field-error" role="alert">
                    {registerErrors.email}
                  </p>
                )}
              </div>

              <div className="field-group">
                <label htmlFor="register-phone">Phone number</label>
                <div className="phone-input-group">
                  <select
                    id="register-phone-country"
                    name="phoneCountry"
                    aria-label="Country"
                    autoComplete="tel-country-code"
                    value={phoneCountry}
                    aria-invalid={Boolean(registerErrors.phoneCountry)}
                    onChange={(e) => {
                      setPhoneCountry(e.target.value)
                      clearRegisterError('phoneCountry')
                      clearRegisterError('phone')
                    }}
                  >
                    {countryOptions.map((c) => (
                      <option key={c.code} value={c.code}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                  <input
                    id="register-phone"
                    name="phone"
                    type="tel"
                    autoComplete="tel-national"
                    placeholder="415 555 2671"
                    value={phone}
                    aria-required="true"
                    aria-invalid={Boolean(registerErrors.phone)}
                    aria-describedby={
                      registerErrors.phone ? 'register-phone-error' : 'register-phone-hint'
                    }
                    onChange={(e) => {
                      setPhone(e.target.value)
                      clearRegisterError('phone')
                    }}
                  />
                </div>
                {registerErrors.phone ? (
                  <p id="register-phone-error" className="field-error" role="alert">
                    {registerErrors.phone}
                  </p>
                ) : (
                  <p id="register-phone-hint" className="field-hint">
                    Enter a valid number for the selected country (saved in E.164 format).
                  </p>
                )}
              </div>

              <div className="field-group">
                <label htmlFor="register-password">Password</label>
                <div className="password-input-wrap">
                  <input
                    id="register-password"
                    name="password"
                    type={showRegisterPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    placeholder={`At least ${PASSWORD_MIN_LENGTH} characters`}
                    value={registerPassword}
                    aria-required="true"
                    aria-invalid={Boolean(registerErrors.password)}
                    aria-describedby={
                      registerErrors.password
                        ? 'register-password-error'
                        : 'register-password-hint'
                    }
                    onChange={(e) => {
                      setRegisterPassword(e.target.value)
                      clearRegisterError('password')
                    }}
                  />
                  <button
                    type="button"
                    className="password-toggle"
                    aria-label={showRegisterPassword ? 'Hide password' : 'Show password'}
                    aria-pressed={showRegisterPassword}
                    onClick={() => setShowRegisterPassword((prev) => !prev)}
                  >
                    <EyeIcon open={showRegisterPassword} />
                  </button>
                </div>
                {registerErrors.password ? (
                  <p id="register-password-error" className="field-error" role="alert">
                    {registerErrors.password}
                  </p>
                ) : (
                  <p id="register-password-hint" className="field-hint">
                    Use 12–128 characters. Any characters and spaces are preserved as typed.
                  </p>
                )}
              </div>

              <div className="field-group">
                <label htmlFor="register-confirm-password">Confirm password</label>
                <div className="password-input-wrap">
                  <input
                    id="register-confirm-password"
                    name="confirmPassword"
                    type={showConfirmPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    placeholder="Re-enter your password"
                    value={confirmPassword}
                    aria-required="true"
                    aria-invalid={Boolean(registerErrors.confirmPassword)}
                    aria-describedby={
                      registerErrors.confirmPassword ? 'register-confirm-password-error' : undefined
                    }
                    onChange={(e) => {
                      setConfirmPassword(e.target.value)
                      clearRegisterError('confirmPassword')
                    }}
                  />
                  <button
                    type="button"
                    className="password-toggle"
                    aria-label={
                      showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'
                    }
                    aria-pressed={showConfirmPassword}
                    onClick={() => setShowConfirmPassword((prev) => !prev)}
                  >
                    <EyeIcon open={showConfirmPassword} />
                  </button>
                </div>
                {registerErrors.confirmPassword && (
                  <p id="register-confirm-password-error" className="field-error" role="alert">
                    {registerErrors.confirmPassword}
                  </p>
                )}
              </div>

              <button type="submit" className="btn primary auth-submit-btn" disabled={submitting}>
                {submitting ? 'Creating account...' : 'Create account'}
              </button>
            </form>
          )}

          <p className="auth-switch-footer">
            {mode === 'login' ? (
              <>
                New to API Sentinel?{' '}
                <button type="button" onClick={() => switchMode('register')}>
                  Create an account
                </button>
              </>
            ) : (
              <>
                Already have an account?{' '}
                <button type="button" onClick={() => switchMode('login')}>
                  Sign in
                </button>
              </>
            )}
          </p>
        </div>
      </main>
    </div>
  )
}
