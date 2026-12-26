/**
 * features/login/pages/GuestJoinPage.tsx
 * ---------------------------------------------------------------------------
 * The group-link page (feature: easy-login, story 15; NFR-001, NFR-004): everyone in the
 * meeting opens the same link, types their name and is in the feed. One field, one button,
 * phone first.
 *
 * WORLD: PARTICIPANT, PRE-AUTH, like `JoinPage`, whose stylesheet it shares: plain HTML,
 * FontAwesome, no MUI and no COBRA (`GuestJoinPage.test.tsx` scans for both).
 *
 * THE TOKEN leaves the address bar before anything is sent and travels only in the POST
 * body. Unlike a personal link it is kept in this tab's `sessionStorage` until the join
 * succeeds (`../guestJoinDraft`), because a guest who pulls to refresh has to be able to
 * carry on. No `console` call, and no error here carries it.
 *
 * ONE ACCOUNT PER GUEST:
 *   - `inFlightRef` drops a second tap in the same tick, before React can disable the button;
 *   - every attempt sends the same `joinKey`, so a retry after a lost answer, or a refresh
 *     mid-join, returns the account that was made;
 *   - a browser already signed in to this exercise is offered "Continue as …" first.
 *
 * WHAT THE GUEST SEES when it does not work: problems they can fix here (the name, a busy
 * moment, a link that is full, closed or early) keep the form and what they typed. Ones they
 * cannot (a wrong, expired or finished link) replace it.
 *
 * SCENARIO TIME (COR-053): no time is shown. TELEMETRY: the server records the join.
 */

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faCircleInfo,
  faCircleNotch,
  faTowerBroadcast,
  faTriangleExclamation,
} from '@fortawesome/free-solid-svg-icons'
import { resolveExerciseContext } from '@/core/exerciseContext'
import { takeReturnTo } from '@/core/auth/returnTo'
import { GUEST_JOIN_PATH, LOGIN_PATH } from '@/features/app-shell/constants'
import { completeSignIn, SIGNED_IN_PATH } from '../completeSignIn'
import {
  clearGuestJoinDraft,
  readGuestJoinDraft,
  saveGuestJoinDraft,
  type GuestJoinDraft,
} from '../guestJoinDraft'
import { useKeepSubmitVisible } from '../hooks/useKeepSubmitVisible'
import { resolveCurrentIdentity, type CurrentIdentity } from '../services/currentIdentity'
import {
  GUEST_NAME_MAX_LENGTH,
  GuestJoinError,
  joinAsGuest,
  newJoinKey,
  type GuestJoinFailure,
} from '../services/guestJoinService'
import styles from './JoinPage.module.css'
import guestStyles from './GuestJoinPage.module.css'

/** Problems with the name: shown under the field. */
type NameFailure = 'name-invalid' | 'name-taken'

/** Problems nothing on this page can fix: they replace the form. */
type FinalFailure = 'link-invalid' | 'link-expired' | 'exercise-ended'

const NAME_REQUIRED = 'Type your name to join.'
const NAME_TAKEN = 'That name is taken. Try adding an initial.'
const NAME_INVALID = 'Use only letters, numbers and spaces in your name.'

const FINAL_COPY: Readonly<Record<FinalFailure | 'no-link', string>> = {
  'link-invalid': "This link isn't working any more. Ask your host for the current one.",
  'link-expired': 'This link has expired. Ask your host for a new one.',
  'exercise-ended': 'This session has ended, so nobody new can join.',
  'no-link': 'To join, open the link your host shared again.',
}

/** Problems worth another try with the same name: shown above the button. */
type RetryFailure = Exclude<GuestJoinFailure, NameFailure | FinalFailure>

const RETRY_COPY: Readonly<Record<RetryFailure, string>> = {
  'link-closed': 'Joining is closed right now. Ask your host to open it, then try again.',
  'link-full': 'This session is full. Ask your host to make room, then try again.',
  'exercise-not-open': "This session isn't open yet. Try again when your host says it is.",
  'rate-limited': 'Lots of people are joining at once. Wait a minute, then try again.',
  unreachable: "Couldn't reach the session. Check your connection and try again.",
}

function isNameFailure(failure: GuestJoinFailure): failure is NameFailure {
  return failure === 'name-invalid' || failure === 'name-taken'
}

function isFinal(failure: GuestJoinFailure): failure is FinalFailure {
  return failure in FINAL_COPY
}

/** The draft to work from: the link just opened, or the one a refresh left behind. */
function startingDraft(routeToken: string | undefined): GuestJoinDraft | null {
  const stored = readGuestJoinDraft()
  if (!routeToken || stored?.token === routeToken) return stored
  return { token: routeToken, joinKey: newJoinKey(), name: '' }
}

function scrubTokenFromAddressBar(): void {
  try {
    window.history.replaceState(window.history.state, '', GUEST_JOIN_PATH)
  } catch {
    // The address stays as it was; joining still works.
  }
}

export function GuestJoinPage() {
  const { token: routeToken } = useParams<{ token: string }>()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { data: exercise } = useQuery({
    queryKey: ['login', 'exercise-context'],
    queryFn: resolveExerciseContext,
    retry: false,
  })

  const [draft, setDraft] = useState(() => startingDraft(routeToken))
  const [name, setName] = useState(draft?.name ?? '')
  const [identity, setIdentity] = useState<CurrentIdentity | null>(draft ? null : { kind: 'nobody' })
  const [joining, setJoining] = useState(false)
  const [nameError, setNameError] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [final, setFinal] = useState<FinalFailure | 'no-link' | null>(draft ? null : 'no-link')

  const inFlightRef = useRef(false)
  const mountedRef = useRef(false)
  const formRef = useRef<HTMLFormElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const regionRef = useRef<HTMLDivElement>(null)
  useKeepSubmitVisible(formRef)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // Keep the link for a refresh first, then take it out of the address bar.
  useEffect(() => {
    if (draft === null) return
    saveGuestJoinDraft(draft)
    scrubTokenFromAddressBar()
  }, [draft])

  // Asked once: "Join as someone else" must not bring the same offer back.
  const askedRef = useRef(false)
  useEffect(() => {
    if (draft === null || askedRef.current) return
    askedRef.current = true
    void resolveCurrentIdentity().then(found => {
      if (mountedRef.current) setIdentity(found)
    })
  }, [draft])

  const showForm = final === null && (identity?.kind === 'nobody' || identity?.kind === 'staff')

  // A mouse user can type at once. On a phone this would throw the keyboard over the page.
  useEffect(() => {
    if (showForm && window.matchMedia?.('(hover: hover)').matches) inputRef.current?.focus()
  }, [showForm])

  // A message that replaces the form takes focus, so it is not missed.
  useEffect(() => {
    if (final !== null || identity?.kind === 'participant') regionRef.current?.focus()
  }, [final, identity])

  const join = useCallback(async (current: GuestJoinDraft, displayName: string) => {
    if (inFlightRef.current) return
    inFlightRef.current = true
    setJoining(true)
    setNameError(null)
    setProblem(null)
    saveGuestJoinDraft({ ...current, name: displayName })
    try {
      const envelope = await joinAsGuest({ ...current, displayName })
      // Left while it was in flight: the draft is kept, so coming back finishes the same join.
      if (!mountedRef.current) return
      clearGuestJoinDraft()
      completeSignIn(
        { token: envelope.token, refreshToken: envelope.refreshToken },
        {
          persist: true,
          navigate,
          queryClient,
          returnTo: takeReturnTo(),
          groupLinkGuest: true,
        },
      )
    } catch (caught) {
      if (!mountedRef.current) return
      const failure = caught instanceof GuestJoinError ? caught.failure : 'unreachable'
      setJoining(false)
      if (isNameFailure(failure)) {
        const words = caught instanceof GuestJoinError ? caught.nameMessage : undefined
        setNameError(failure === 'name-taken' ? NAME_TAKEN : words ?? NAME_INVALID)
        inputRef.current?.focus()
      } else if (isFinal(failure)) {
        clearGuestJoinDraft()
        setFinal(failure)
      } else {
        setProblem(RETRY_COPY[failure])
      }
    } finally {
      inFlightRef.current = false
    }
  }, [navigate, queryClient])

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (draft === null) return
    const displayName = name.trim()
    if (displayName === '') {
      setNameError(NAME_REQUIRED)
      inputRef.current?.focus()
      return
    }
    void join(draft, displayName)
  }

  /** Someone else on this device: a new key, or the last guest's account would answer. */
  const joinAsSomeoneElse = () => {
    if (draft) setDraft({ ...draft, joinKey: newJoinKey(), name: '' })
    setName('')
    setIdentity({ kind: 'nobody' })
  }

  const continueAsBefore = () => {
    clearGuestJoinDraft()
    navigate(SIGNED_IN_PATH, { replace: true })
  }

  const title = exercise?.exerciseName

  return (
    <main className={styles.page}>
      <div className={styles.card}>
        <div className={styles.brandRow}>
          <FontAwesomeIcon icon={faTowerBroadcast} aria-hidden className={styles.brandIcon} />
          <span className={styles.brandLabel}>Pulse</span>
        </div>

        <h1 className={styles.heading}>{title ? `Join ${title}` : 'Join the session'}</h1>

        {final !== null ? (
          <>
            <div
              ref={regionRef}
              tabIndex={-1}
              role={final === 'no-link' ? 'status' : 'alert'}
              className={`${styles.region} ${final === 'no-link' ? styles.notice : styles.alert}`}
            >
              <FontAwesomeIcon
                icon={final === 'no-link' ? faCircleInfo : faTriangleExclamation}
                aria-hidden
                className={styles.regionIcon}
              />
              <p className={styles.message}>{FINAL_COPY[final]}</p>
            </div>
            <Link to={LOGIN_PATH} className={guestStyles.quietAction}>
              I already have a sign-in
            </Link>
          </>
        ) : null}

        {final === null && identity === null ? (
          <div role="status" className={`${styles.region} ${styles.status}`}>
            <FontAwesomeIcon
              icon={faCircleNotch}
              aria-hidden
              className={`${styles.regionIcon} ${styles.spinner}`}
            />
            <p className={styles.message}>One moment…</p>
          </div>
        ) : null}

        {final === null && identity?.kind === 'participant' ? (
          <>
            <div
              ref={regionRef}
              tabIndex={-1}
              role="status"
              className={`${styles.region} ${styles.notice}`}
            >
              <FontAwesomeIcon icon={faCircleInfo} aria-hidden className={styles.regionIcon} />
              <p className={styles.message}>You have already joined on this device.</p>
            </div>
            <button type="button" className={styles.action} onClick={continueAsBefore}>
              Continue as {identity.name}
            </button>
            <button type="button" className={guestStyles.quietAction} onClick={joinAsSomeoneElse}>
              Join as someone else
            </button>
          </>
        ) : null}

        {showForm ? (
          <form ref={formRef} className={guestStyles.form} onSubmit={submit} noValidate>
            {identity?.kind === 'staff' ? (
              <div className={`${styles.region} ${styles.notice}`}>
                <FontAwesomeIcon icon={faCircleInfo} aria-hidden className={styles.regionIcon} />
                <p className={styles.message}>
                  You are signed in as staff here. Joining signs you out of the staff pages. To
                  keep both, open the link in a private window.
                </p>
              </div>
            ) : null}

            <div className={guestStyles.field}>
              <label className={guestStyles.label} htmlFor="guest-name">Your name</label>
              <input
                ref={inputRef}
                id="guest-name"
                name="name"
                type="text"
                className={guestStyles.input}
                value={name}
                onChange={event => {
                  setName(event.target.value)
                  setNameError(null)
                  if (draft) saveGuestJoinDraft({ ...draft, name: event.target.value })
                }}
                autoComplete="name"
                autoCapitalize="words"
                spellCheck={false}
                enterKeyHint="go"
                maxLength={GUEST_NAME_MAX_LENGTH}
                readOnly={joining}
                aria-required
                aria-invalid={nameError !== null}
                aria-describedby={nameError !== null ? 'guest-name-error' : 'guest-name-hint'}
              />
              {nameError === null ? (
                <p id="guest-name-hint" className={guestStyles.hint}>
                  Everyone in the session will see it.
                </p>
              ) : (
                <div id="guest-name-error" role="alert" className={guestStyles.fieldError}>
                  <FontAwesomeIcon
                    icon={faTriangleExclamation}
                    aria-hidden
                    className={styles.regionIcon}
                  />
                  <div>
                    <p className={styles.message}>{nameError}</p>
                    {nameError === NAME_TAKEN ? (
                      <p className={styles.message}>
                        Already joined on another device? Ask your host for your own link.
                      </p>
                    ) : null}
                  </div>
                </div>
              )}
            </div>

            {problem !== null ? (
              <div role="alert" className={`${styles.region} ${styles.alert}`}>
                <FontAwesomeIcon
                  icon={faTriangleExclamation}
                  aria-hidden
                  className={styles.regionIcon}
                />
                <p className={styles.message}>{problem}</p>
              </div>
            ) : null}

            <button type="submit" className={styles.action} aria-disabled={joining}>
              {joining ? (
                <>
                  <FontAwesomeIcon
                    icon={faCircleNotch}
                    aria-hidden
                    className={`${guestStyles.buttonIcon} ${styles.spinner}`}
                  />
                  Joining…
                </>
              ) : problem !== null ? 'Try again' : 'Join'}
            </button>
            <p role="status" className={guestStyles.visuallyHidden}>{joining ? 'Joining' : ''}</p>
          </form>
        ) : null}
      </div>
    </main>
  )
}
