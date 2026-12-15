/**
 * features/participantPasswordReset/pages/ParticipantResetPasswordPage.tsx
 * ---------------------------------------------------------------------------
 * The participant set-password page (identity-auth-roles story 21, #576): `/reset`. Reached two
 * ways, both pre-auth:
 *
 *   - a reset link: `/reset#token=...` (the fragment is read on first render and stripped from
 *     the address bar in an effect; idempotent, so StrictMode double-runs are harmless);
 *   - the temporary-password sign-in: the sign-in page navigates here with the token in ROUTER
 *     STATE (`{ resetToken }`), never in a URL. The state is cleared from the history entry once
 *     read. Copy then says "Choose a new password to finish signing in."
 *
 * TWO WORLDS: PARTICIPANT, brand-neutral consumer skin (the sign-in page's CSS Module). NO COBRA,
 * NO `@/theme/*`, NO `@mui/*`. Product label only, never the exercise name (#376). Scenario
 * time: N/A.
 *
 * Flow: New + Confirm password (8 or more characters, hinted live and judged by the server).
 * Submit POSTs `{ token, newPassword }` once. `invalid-token` (400) is TERMINAL and uniform ("This
 * link is invalid or has expired. Ask your exercise controller for a new one."); other 400 codes
 * map through `POLICY_MESSAGES` (the staff page's mapping, with the participant 8-character
 * floor); 429 has its own copy. Success shows "Password set" and a real Sign in link to `/login`
 * (the participant then signs in with the new password; no session is created here).
 *
 * The token is never put in a URL query, never logged, never rendered; it lives in component
 * state and the POST body only.
 *
 * A11y (WCAG 2.1 AA): labelled fields, show/hide toggle with `aria-pressed`, `autocomplete=
 * new-password`, errors in `role="alert"` with an icon, in-flight in a polite status region,
 * focus moves to the result heading or the error.
 */

import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faCircleCheck,
  faTowerBroadcast,
  faTriangleExclamation,
} from '@fortawesome/free-solid-svg-icons'
import { LOGIN_PATH } from '@/features/app-shell/constants'
import styles from '@/features/login/pages/ParticipantSignInPage.module.css'
import {
  PARTICIPANT_INVALID_TOKEN_CODE,
  PARTICIPANT_MIN_PASSWORD_LENGTH,
  ParticipantPasswordError,
  resetParticipantPassword,
} from '../services/participantPasswordService'
import { readFragmentToken, readStateToken, stripResetFragment } from '../resetToken'

export const PARTICIPANT_INVALID_LINK_MESSAGE =
  'This link is invalid or has expired. Ask your exercise controller for a new one.'
export const PARTICIPANT_FINISH_SIGN_IN_MESSAGE = 'Choose a new password to finish signing in.'
const RATE_LIMIT_MESSAGE = 'Too many tries. Wait a minute and try again.'
const GENERIC_POLICY_MESSAGE = 'Choose a different password.'
const MISMATCH_MESSAGE = 'The two passwords do not match.'
const UNREACHABLE_MESSAGE = 'Could not reach the server. Check your connection and try again.'

/** Known server policy codes -> plain messages (participant floor: 8). Unknown -> generic. */
const POLICY_MESSAGES: Readonly<Record<string, string>> = {
  'password-too-short': `Use at least ${PARTICIPANT_MIN_PASSWORD_LENGTH} characters.`,
  'password-too-long': 'Use no more than 128 characters.',
  'password-too-common': 'That password is too common. Choose a less guessable one.',
  'password-contains-personal-info': 'Do not include your name, email, or username in the password.',
}

type Phase = 'form' | 'success' | 'invalid'

export function ParticipantResetPasswordPage() {
  const location = useLocation()
  const navigate = useNavigate()
  // Read once (pure): router state first (temporary-password flow), else the fragment.
  const [source] = useState(() => {
    const fromState = readStateToken(location.state)
    if (fromState !== null) return { token: fromState, fromSignIn: true }
    return { token: readFragmentToken(), fromSignIn: false }
  })
  const { token, fromSignIn } = source

  const [phase, setPhase] = useState<Phase>(token === null ? 'invalid' : 'form')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [reveal, setReveal] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const inFlight = useRef(false)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const errorRef = useRef<HTMLParagraphElement>(null)

  useEffect(() => {
    stripResetFragment()
    // Drop the token from the history entry's state too (a reload must not resurrect it).
    if (fromSignIn) navigate(location.pathname, { replace: true, state: null })
  }, [fromSignIn, location.pathname, navigate])

  useEffect(() => {
    if (phase !== 'form') headingRef.current?.focus()
  }, [phase])

  useEffect(() => {
    if (error) errorRef.current?.focus()
  }, [error])

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (inFlight.current || token === null) return
    if (password !== confirm) {
      setError(MISMATCH_MESSAGE)
      return
    }
    inFlight.current = true
    setSubmitting(true)
    setError(null)
    resetParticipantPassword({ token, newPassword: password })
      .then(() => {
        setPassword('')
        setConfirm('')
        setPhase('success')
      })
      .catch((caught: unknown) => {
        const failure = caught instanceof ParticipantPasswordError ? caught : undefined
        if (failure?.status === 400 && failure.code === PARTICIPANT_INVALID_TOKEN_CODE) {
          // Terminal: the form never comes back, so drop the typed password now.
          setPassword('')
          setConfirm('')
          setPhase('invalid')
        } else if (failure?.status === 400) {
          setError(POLICY_MESSAGES[failure.code ?? ''] ?? GENERIC_POLICY_MESSAGE)
        } else if (failure?.status === 429) {
          setError(RATE_LIMIT_MESSAGE)
        } else {
          setError(UNREACHABLE_MESSAGE)
        }
      })
      .finally(() => {
        inFlight.current = false
        setSubmitting(false)
      })
  }

  let content
  if (phase === 'success') {
    content = (
      <div data-testid="participant-reset-success" className={styles.linkButtonRow}>
        <h1 className={styles.heading} tabIndex={-1} ref={headingRef}>
          Password set
        </h1>
        <p role="status" className={styles.result}>
          <FontAwesomeIcon icon={faCircleCheck} aria-hidden />
          <span>You can now sign in with your new password.</span>
        </p>
        <Link to={LOGIN_PATH} className={styles.submitLink}>
          Sign in
        </Link>
      </div>
    )
  } else if (phase === 'invalid') {
    content = (
      <div data-testid="participant-reset-invalid" className={styles.linkButtonRow}>
        <h1 className={styles.heading} tabIndex={-1} ref={headingRef}>
          Link not valid
        </h1>
        <p role="alert" className={styles.alert}>
          <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden />
          <span>{PARTICIPANT_INVALID_LINK_MESSAGE}</span>
        </p>
        <p className={styles.forgotRow}>
          <Link to={LOGIN_PATH} className={styles.textLink}>
            Back to sign-in
          </Link>
        </p>
      </div>
    )
  } else {
    const fieldType = reveal ? 'text' : 'password'
    content = (
      <>
        <h1 className={styles.heading}>{fromSignIn ? 'Choose a new password' : 'Set your password'}</h1>
        {fromSignIn ? <p className={styles.body}>{PARTICIPANT_FINISH_SIGN_IN_MESSAGE}</p> : null}
        <form
          className={styles.form}
          aria-label="Set your password"
          method="post"
          onSubmit={handleSubmit}
        >
          <div className={styles.field}>
            <label htmlFor="participant-reset-password" className={styles.label}>
              New password
            </label>
            <input
              id="participant-reset-password"
              name="newPassword"
              type={fieldType}
              autoComplete="new-password"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="next"
              aria-describedby="participant-reset-hint"
              className={styles.input}
              value={password}
              onChange={event => setPassword(event.target.value)}
              readOnly={submitting}
              required
            />
            <p id="participant-reset-hint" className={styles.hint}>
              At least {PARTICIPANT_MIN_PASSWORD_LENGTH} characters.
            </p>
          </div>
          <div className={styles.field}>
            <label htmlFor="participant-reset-confirm" className={styles.label}>
              Confirm new password
            </label>
            <input
              id="participant-reset-confirm"
              name="confirmPassword"
              type={fieldType}
              autoComplete="new-password"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="go"
              className={styles.input}
              value={confirm}
              onChange={event => setConfirm(event.target.value)}
              readOnly={submitting}
              required
            />
          </div>
          <button
            type="button"
            className={styles.revealButton}
            aria-pressed={reveal}
            onClick={() => setReveal(value => !value)}
          >
            Show passwords
          </button>
          <button type="submit" className={styles.submitButton} aria-disabled={submitting}>
            Set password
          </button>
        </form>
        {error ? (
          <p
            role="alert"
            tabIndex={-1}
            ref={errorRef}
            data-testid="participant-reset-error"
            className={styles.alert}
          >
            <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden />
            <span>{error}</span>
          </p>
        ) : null}
        <p role="status" aria-live="polite" className={styles.status}>
          {submitting ? 'Setting password…' : ''}
        </p>
      </>
    )
  }

  return (
    <main className={styles.page}>
      <div className={styles.card}>
        <div className={styles.brandRow}>
          <FontAwesomeIcon icon={faTowerBroadcast} aria-hidden className={styles.brandIcon} />
          <span className={styles.brandLabel}>Pulse</span>
        </div>
        {content}
      </div>
    </main>
  )
}

export default ParticipantResetPasswordPage
