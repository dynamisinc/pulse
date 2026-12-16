/**
 * features/staffPasswordReset/pages/StaffForgotPasswordPage.tsx
 * ---------------------------------------------------------------------------
 * The staff "Forgot password?" page (identity-auth-roles story 21, #576; Tom's decision 6,
 * 2026-12-15): `/staff/forgot`, optionally `/staff/forgot?org=harbor-county` when the person came
 * from an org address (`/o/{slug}`). STAFF world (COBRA), PRE-auth: mounts its own `cobraTheme`
 * like the sign-in page and uses only `@/theme/styledComponents` for fields and buttons.
 *
 * ONE answer for everything. The server always answers 202 and never says whether the email has
 * an account; this page matches it. Every 2xx and every 4xx except 429 shows the SAME
 * confirmation, which also tells the truth about the mailer ("Email isn't switched on yet
 * everywhere: ask your organization admin for a reset link"). 429 has its own fixed copy (never
 * the server's text); 5xx and network failures say "try again" and keep the typed email. The
 * page NEVER shows or builds a link: a reset link only ever reaches a person by email or from an
 * org admin.
 *
 * The `?org=` value is trimmed, lower-cased and checked against the sign-in page's slug pattern;
 * a malformed one is ignored (no `orgSlug` sent) rather than echoed.
 *
 * A11y (WCAG 2.1 AA): a labelled form, email `autocomplete="username"`, native Enter submit,
 * in-flight in `role="status"`, the confirmation and any error in `role="alert"`/`status` with an
 * icon (never colour alone), focus moves to the confirmation heading, a back link to sign-in.
 * Scenario time: N/A (staff world, pre-auth).
 */

import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Box, Stack, Typography } from '@mui/material'
import { ThemeProvider } from '@mui/material/styles'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faCircleCheck,
  faCircleNotch,
  faTriangleExclamation,
} from '@fortawesome/free-solid-svg-icons'
import {
  CobraLinkButton,
  CobraPrimaryButton,
  CobraTextField,
} from '@/theme/styledComponents'
import { cobraTheme } from '@/theme/cobraTheme'
import { STAFF_LOGIN_PATH, STAFF_ORG_LOGIN_PATH } from '@/features/app-shell/constants'
import { ORG_SLUG_PATTERN } from '@/core/auth/staffSignInSlug'
import {
  ForgotPasswordError,
  requestStaffPasswordReset,
} from '../services/forgotPasswordService'

export const STAFF_FORGOT_CONFIRMATION =
  "If that email has a Pulse account, we've sent a reset link."
export const STAFF_FORGOT_FALLBACK =
  "Nothing arriving? Email isn't switched on yet everywhere: ask your organization admin for a reset link."
export const STAFF_FORGOT_RATE_LIMIT_MESSAGE =
  'Too many requests from here. Wait a minute, then try again.'
export const STAFF_FORGOT_RETRY_MESSAGE = "Pulse couldn't be reached just now. Try again."

/** Where "Back to sign-in" goes: the org address when the person came from one. */
function signInPathFor(orgSlug: string | undefined): string {
  return orgSlug ? STAFF_ORG_LOGIN_PATH.replace(':slug', orgSlug) : STAFF_LOGIN_PATH
}

function ForgotBody() {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const rawOrg = params.get('org')?.trim().toLowerCase()
  const orgSlug = rawOrg !== undefined && ORG_SLUG_PATTERN.test(rawOrg) ? rawOrg : undefined

  const [email, setEmail] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [sent, setSent] = useState(false)
  const inFlight = useRef(false)
  const emailRef = useRef<HTMLInputElement>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    emailRef.current?.focus()
  }, [])

  useEffect(() => {
    if (sent) headingRef.current?.focus()
  }, [sent])

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (inFlight.current) return
    inFlight.current = true
    setSubmitting(true)
    setError(null)
    requestStaffPasswordReset({ email: email.trim(), ...(orgSlug ? { orgSlug } : {}) })
      .then(() => setSent(true))
      .catch((caught: unknown) => {
        const status = caught instanceof ForgotPasswordError ? caught.status : undefined
        if (status === 429) {
          setError(STAFF_FORGOT_RATE_LIMIT_MESSAGE)
        } else if (status !== undefined && status >= 400 && status < 500) {
          // Uniform: a 4xx must not tell anyone anything about the account.
          setSent(true)
        } else {
          setError(STAFF_FORGOT_RETRY_MESSAGE)
        }
      })
      .finally(() => {
        inFlight.current = false
        setSubmitting(false)
      })
  }

  const back = (
    <CobraLinkButton type="button" onClick={() => navigate(signInPathFor(orgSlug))}>
      Back to sign-in
    </CobraLinkButton>
  )

  if (sent) {
    return (
      <Stack sx={{ gap: 2 }} data-testid="staff-forgot-confirmation">
        <Typography variant="h5" component="h1" tabIndex={-1} ref={headingRef}>
          Check your email
        </Typography>
        <Stack role="status" direction="row" sx={{ alignItems: 'flex-start', gap: 1 }}>
          <Box component="span" sx={{ mt: '2px' }}>
            <FontAwesomeIcon icon={faCircleCheck} aria-hidden />
          </Box>
          <Typography variant="body1">
            {STAFF_FORGOT_CONFIRMATION} {STAFF_FORGOT_FALLBACK}
          </Typography>
        </Stack>
        {back}
      </Stack>
    )
  }

  return (
    <Box
      component="form"
      onSubmit={handleSubmit}
      aria-label="Forgot password"
      data-testid="staff-forgot-form"
      sx={{ display: 'flex', flexDirection: 'column', gap: 2, width: '100%' }}
    >
      <Typography variant="h5" component="h1">
        Forgot your password?
      </Typography>
      <Typography variant="body2" sx={{ color: 'text.secondary' }}>
        Enter your sign-in email and we&apos;ll send a link to set a new password.
      </Typography>
      <CobraTextField
        label="Email"
        name="email"
        type="email"
        autoComplete="username"
        value={email}
        onChange={event => setEmail(event.target.value)}
        inputRef={emailRef}
        slotProps={{
          htmlInput: {
            readOnly: submitting,
            autoCapitalize: 'none',
            autoCorrect: 'off',
            spellCheck: false,
          },
        }}
        required
        fullWidth
      />
      <CobraPrimaryButton type="submit" aria-disabled={submitting} fullWidth>
        Send reset link
      </CobraPrimaryButton>
      {/* Always mounted, so screen readers announce "Sending…" when it appears (a live region
          inserted together with its text is often not read). */}
      <Stack
        direction="row"
        role="status"
        aria-live="polite"
        sx={{ alignItems: 'center', gap: 1, color: 'text.secondary' }}
      >
        {submitting ? (
          <>
            <FontAwesomeIcon icon={faCircleNotch} spin aria-hidden />
            <Typography variant="body2">Sending…</Typography>
          </>
        ) : null}
      </Stack>
      {error ? (
        <Stack
          role="alert"
          direction="row"
          data-testid="staff-forgot-error"
          sx={{ alignItems: 'flex-start', gap: 1, color: 'error.main' }}
        >
          <Box component="span" sx={{ mt: '2px' }}>
            <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden />
          </Box>
          <Typography variant="body2">{error}</Typography>
        </Stack>
      ) : null}
      {back}
    </Box>
  )
}

/** `/staff/forgot`. See the module header. */
export function StaffForgotPasswordPage() {
  return (
    <ThemeProvider theme={cobraTheme}>
      <Box
        sx={{
          display: 'flex',
          minHeight: '100vh',
          alignItems: 'center',
          justifyContent: 'center',
          bgcolor: 'background.default',
          p: 2,
        }}
      >
        <Box sx={{ width: '100%', maxWidth: 400 }}>
          <ForgotBody />
        </Box>
      </Box>
    </ThemeProvider>
  )
}

export default StaffForgotPasswordPage
