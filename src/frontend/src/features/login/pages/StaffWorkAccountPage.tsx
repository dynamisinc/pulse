/**
 * features/login/pages/StaffWorkAccountPage.tsx
 * ---------------------------------------------------------------------------
 * Where staff come back to after signing in with a work account: `/staff/sso#ticket=…`, or
 * `#error=…`. STAFF world (COBRA), PRE-auth. It exchanges the ticket for a staff session and hands
 * off through the shared `completeSignIn`, like every other sign-in page.
 *
 * The ticket is a credential, though only in the tab that began. It is read once into memory, the
 * address bar is cleaned before the request goes out, and it travels in a POST body only.
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Box, Stack, Typography } from '@mui/material'
import { ThemeProvider } from '@mui/material/styles'
import { Link, useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faCircleCheck, faCircleNotch, faClock, faTriangleExclamation,
} from '@fortawesome/free-solid-svg-icons'
import { CobraPrimaryButton } from '@/theme/styledComponents'
import { cobraTheme } from '@/theme/cobraTheme'
import { STAFF_LOGIN_PATH, STAFF_WORK_ACCOUNT_PATH } from '@/features/app-shell/constants'
import { OrganizationChoice } from '../components/OrganizationChoice'
import { completeSignIn } from '../completeSignIn'
import {
  isStaffOrgChoiceResponse,
  StaffSignInError,
  type StaffOrgChoice,
  type StaffOrgChoiceResponse,
  type StaffOrgLoginResponse,
} from '../services/staffSignInService'
import {
  chooseWorkAccountOrganization,
  completeWorkAccountSignIn,
  forgetPendingWorkAccountSignIn,
  readPendingWorkAccountSignIn,
} from '../services/workAccountService'

const APPROVED = 'Pulse is approved for your organization. Its people can sign in with Microsoft now.'
const EXPIRED = 'This sign-in has expired. Go back and sign in again.'
const FAILED =
  'Pulse could not sign you in with your work account. Try again, or use your email and password.'

/** What the server can send back in place of a ticket. */
const CALLBACK_ERRORS = new Map([
  ['declined', 'You did not finish signing in with your work account.'],
  ['needs-approval',
    'Your organization has to approve Pulse first. Ask its IT administrator to approve the app in '
    + 'Microsoft Entra, then sign in again. Until then, use your email and password.'],
  ['not-trusted',
    'Your organization is not set up to sign in to Pulse with work accounts. '
    + 'Use your email and password, or ask your administrator.'],
])

interface Problem {
  readonly message: string
  /** Trying the same ticket again may work. */
  readonly canRetry: boolean
  /** Nothing went wrong: an administrator has to give them a role first. */
  readonly isWaiting?: boolean
}

function problemOf(error: unknown): Problem {
  if (error instanceof StaffSignInError) {
    if (error.status === 401 || error.status === 400) return { message: EXPIRED, canRetry: false }
    if (error.status === 403) {
      return {
        message: error.serverMessage ?? FAILED,
        canRetry: false,
        isWaiting: error.code === 'waiting-for-access',
      }
    }
    if (error.status === 429) {
      return {
        message: 'Too many sign-in attempts from here. Wait a minute, then try again.',
        canRetry: true,
      }
    }
  }
  return {
    message: 'Pulse could not be reached. Check your connection and try again.',
    canRetry: true,
  }
}

function Message({ children, waiting }: {
  readonly children: ReactNode
  readonly waiting?: boolean
}) {
  return (
    <Stack
      direction="row"
      role={waiting ? 'status' : 'alert'}
      sx={{ alignItems: 'flex-start', gap: 1 }}
    >
      <Box component="span" sx={{ mt: '2px' }}>
        <FontAwesomeIcon
          icon={waiting ? faCircleNotch : faTriangleExclamation}
          spin={waiting}
          aria-hidden
        />
      </Box>
      <Typography variant="body1">{children}</Typography>
    </Stack>
  )
}

function BackToSignIn({ to }: { readonly to: string }) {
  return (
    <Box component={Link} to={to} sx={{ alignSelf: 'center', py: 1, color: 'text.primary' }}>
      Back to staff sign-in
    </Box>
  )
}

function WorkAccountBody() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const [answer] = useState(() => new URLSearchParams(window.location.hash.slice(1)))
  const [pending] = useState(readPendingWorkAccountSignIn)
  const ticket = answer.get('ticket')
  const [approved] = useState(() => answer.has('approved'))
  const [problem, setProblem] = useState<Problem | null>(() => {
    if ((ticket && pending) || approved) return null
    const code = answer.get('error')
    const message = code ? (CALLBACK_ERRORS.get(code) ?? FAILED) : EXPIRED
    return { message, canRetry: false }
  })
  const [choice, setChoice] = useState<StaffOrgChoiceResponse | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const inFlightRef = useRef(false)
  const mountedRef = useRef(false)
  const headingRef = useRef<HTMLHeadingElement>(null)

  // The guard makes StrictMode's second effect run, or a double click, a no-op.
  const run = useCallback(async (request: () => Promise<StaffOrgLoginResponse>) => {
    if (inFlightRef.current) return
    inFlightRef.current = true
    setSubmitting(true)
    setProblem(null)
    try {
      const result = await request()
      // Left while this was in flight: do not sign them in behind their back.
      if (!mountedRef.current) return
      if (isStaffOrgChoiceResponse(result)) {
        setChoice(result)
        return
      }
      forgetPendingWorkAccountSignIn()
      completeSignIn(
        { token: result.token, refreshToken: result.refreshToken },
        { persist: false, navigate, queryClient, staffSignInSlug: pending?.orgSlug },
      )
    } catch (error) {
      if (!mountedRef.current) return
      const next = problemOf(error)
      if (!next.canRetry) setChoice(null)
      setProblem(next)
    } finally {
      inFlightRef.current = false
      if (mountedRef.current) setSubmitting(false)
    }
  }, [navigate, pending, queryClient])

  const finish = useCallback(() => {
    if (ticket && pending) void run(() => completeWorkAccountSignIn(ticket, pending))
  }, [ticket, pending, run])

  const hasStarted = useRef(false)
  useEffect(() => {
    mountedRef.current = true
    window.history.replaceState(window.history.state, '', STAFF_WORK_ACCOUNT_PATH)
    if (!hasStarted.current) {
      hasStarted.current = true
      finish()
    }
    return () => {
      mountedRef.current = false
    }
  }, [finish])

  const hasProblem = problem !== null
  useEffect(() => {
    if (choice === null) headingRef.current?.focus()
  }, [choice, hasProblem])

  const loginPath = pending?.orgSlug ? `/o/${pending.orgSlug}` : STAFF_LOGIN_PATH
  if (choice) {
    const choose = (picked: StaffOrgChoice) =>
      void run(() => chooseWorkAccountOrganization({
        choiceToken: choice.choiceToken, orgSlug: picked.slug,
      }))
    return (
      <>
        <Typography variant="h5" component="h1">Signing in to Pulse</Typography>
        <OrganizationChoice
          choose={choice.choose}
          submitting={submitting}
          onChoose={choose}
          onBack={() => navigate(STAFF_LOGIN_PATH)}
        >
          {submitting ? <Message waiting>Signing you in…</Message> : null}
          {problem ? <Message>{problem.message}</Message> : null}
        </OrganizationChoice>
      </>
    )
  }

  if (problem?.isWaiting) {
    return (
      <>
        <Typography variant="h5" component="h1" tabIndex={-1} ref={headingRef}>
          Your account is waiting for access
        </Typography>
        <Stack direction="row" role="status" sx={{ alignItems: 'flex-start', gap: 1 }}>
          <Box component="span" sx={{ mt: '2px' }}>
            <FontAwesomeIcon icon={faClock} aria-hidden />
          </Box>
          <Typography variant="body1">
            {problem.message} Sign in again once they have.
          </Typography>
        </Stack>
        <BackToSignIn to={loginPath} />
      </>
    )
  }

  if (approved) {
    return (
      <>
        <Typography variant="h5" component="h1" tabIndex={-1} ref={headingRef}>Approved</Typography>
        <Stack direction="row" role="status" sx={{ alignItems: 'flex-start', gap: 1 }}>
          <Box component="span" sx={{ mt: '2px' }}>
            <FontAwesomeIcon icon={faCircleCheck} aria-hidden />
          </Box>
          <Typography variant="body1">{APPROVED}</Typography>
        </Stack>
        <BackToSignIn to={loginPath} />
      </>
    )
  }

  return (
    <>
      <Typography variant="h5" component="h1" tabIndex={-1} ref={headingRef}>
        {problem ? 'Pulse could not sign you in' : 'Signing in to Pulse'}
      </Typography>
      {problem ? <Message>{problem.message}</Message> : <Message waiting>Signing you in…</Message>}
      {problem?.canRetry ? (
        <CobraPrimaryButton onClick={finish}>Try again</CobraPrimaryButton>
      ) : null}
      {problem ? <BackToSignIn to={loginPath} /> : null}
    </>
  )
}

/** The page. See the module header. */
export function StaffWorkAccountPage() {
  return (
    <ThemeProvider theme={cobraTheme}>
      <Box
        component="main"
        sx={{
          display: 'flex',
          minHeight: '100vh',
          alignItems: 'center',
          justifyContent: 'center',
          bgcolor: 'background.default',
          color: 'text.primary',
          p: 2,
        }}
      >
        <Stack sx={{ width: '100%', maxWidth: 400, gap: 2 }}>
          <WorkAccountBody />
        </Stack>
      </Box>
    </ThemeProvider>
  )
}
