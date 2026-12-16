/**
 * features/participantPasswordReset/pages/ParticipantForgotPasswordPage.tsx
 * ---------------------------------------------------------------------------
 * The participant "Forgot password?" page (identity-auth-roles story 21, #576; Tom's decision 6,
 * 2026-12-15): `/forgot`, linked from the Password tab of the participant sign-in page.
 *
 * TWO WORLDS: PARTICIPANT, brand-neutral consumer skin, reusing the sign-in page's CSS Module.
 * NO COBRA, NO `@/theme/*`, NO `@mui/*` (a source-scan test pins this). It shows only the
 * product label, never the internal exercise name (#376). Scenario time: N/A (no timestamps).
 *
 * ONE answer for everything. The server always answers 202 and never says whether the email
 * matches anyone; this page matches it. Every 2xx and every 4xx except 429 shows the SAME
 * confirmation, which is also honest about the mailer: email is not switched on everywhere, so
 * "ask your exercise controller for a reset link". 429 has its own fixed copy; 5xx and network
 * failures say "try again" and keep the typed email. A link is NEVER shown here.
 *
 * A11y (WCAG 2.1 AA): labelled `method="post"` form (a script-less submit can never put the
 * email in a GET query), 16 px / 44 px controls, in-flight text in a polite status region, the
 * error in `role="alert"` with an icon, focus moves to the confirmation heading, a real link back
 * to sign-in.
 */

import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faCircleCheck,
  faTowerBroadcast,
  faTriangleExclamation,
} from '@fortawesome/free-solid-svg-icons'
import { LOGIN_PATH } from '@/features/app-shell/constants'
import styles from '@/features/login/pages/ParticipantSignInPage.module.css'
import {
  ParticipantPasswordError,
  requestParticipantPasswordReset,
} from '../services/participantPasswordService'

export const PARTICIPANT_FORGOT_CONFIRMATION =
  "If that email has a Pulse account, we've sent a reset link."
export const PARTICIPANT_FORGOT_FALLBACK =
  "Nothing arriving? Email isn't switched on yet everywhere: ask your exercise controller for a reset link."
const RATE_LIMIT_MESSAGE = 'Too many tries. Wait a minute and try again.'
const RETRY_MESSAGE = "Pulse couldn't be reached just now. Try again."

export function ParticipantForgotPasswordPage() {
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
    requestParticipantPasswordReset(email.trim())
      .then(() => setSent(true))
      .catch((caught: unknown) => {
        const status = caught instanceof ParticipantPasswordError ? caught.status : undefined
        if (status === 429) {
          setError(RATE_LIMIT_MESSAGE)
        } else if (status !== undefined && status >= 400 && status < 500) {
          // Uniform: a 4xx must not tell anyone anything about the account.
          setSent(true)
        } else {
          setError(RETRY_MESSAGE)
        }
      })
      .finally(() => {
        inFlight.current = false
        setSubmitting(false)
      })
  }

  const backLink = (
    <p className={styles.forgotRow}>
      <Link to={LOGIN_PATH} className={styles.textLink}>
        Back to sign-in
      </Link>
    </p>
  )

  return (
    <main className={styles.page}>
      <div className={styles.card}>
        <div className={styles.brandRow}>
          <FontAwesomeIcon icon={faTowerBroadcast} aria-hidden className={styles.brandIcon} />
          <span className={styles.brandLabel}>Pulse</span>
        </div>

        {sent ? (
          <div data-testid="participant-forgot-confirmation" className={styles.linkButtonRow}>
            <h1 className={styles.heading} tabIndex={-1} ref={headingRef}>
              Check your email
            </h1>
            <p role="status" className={styles.result}>
              <FontAwesomeIcon icon={faCircleCheck} aria-hidden />
              <span>
                {PARTICIPANT_FORGOT_CONFIRMATION} {PARTICIPANT_FORGOT_FALLBACK}
              </span>
            </p>
            {backLink}
          </div>
        ) : (
          <>
            <h1 className={styles.heading}>Forgot your password?</h1>
            <p className={styles.body}>
              Enter your email and we&apos;ll send a link to set a new password.
            </p>
            <form
              className={styles.form}
              aria-label="Forgot password"
              method="post"
              onSubmit={handleSubmit}
            >
              <div className={styles.field}>
                <label htmlFor="participant-forgot-email" className={styles.label}>
                  Email
                </label>
                <input
                  id="participant-forgot-email"
                  ref={emailRef}
                  name="email"
                  type="email"
                  autoComplete="username"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  inputMode="email"
                  enterKeyHint="go"
                  className={styles.input}
                  value={email}
                  onChange={event => setEmail(event.target.value)}
                  readOnly={submitting}
                  required
                />
              </div>
              <button
                type="submit"
                className={styles.submitButton}
                aria-disabled={submitting}
              >
                Send reset link
              </button>
            </form>
            {error ? (
              <p role="alert" data-testid="participant-forgot-error" className={styles.alert}>
                <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden />
                <span>{error}</span>
              </p>
            ) : null}
            <p role="status" aria-live="polite" className={styles.status}>
              {submitting ? 'Sending…' : ''}
            </p>
            {backLink}
          </>
        )}
      </div>
    </main>
  )
}

export default ParticipantForgotPasswordPage
