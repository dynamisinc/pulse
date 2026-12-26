/**
 * features/login/pages/StaffCadenceSignOnPage.tsx
 * ---------------------------------------------------------------------------
 * Where "Open in Pulse" in Cadence lands: `/staff/sign-on#<code>`. STAFF world (COBRA),
 * PRE-auth. It exchanges the one-time code for a staff session and hands off through the shared
 * `completeSignIn`, like every other sign-in page.
 *
 * The code is a credential. It is read once into memory, the address bar is cleaned before the
 * request goes out, and it travels in a POST body only. It works once and for a minute, so a
 * refusal is final: the way forward is to open Pulse from Cadence again, or to sign in here.
 *
 * If somebody is already signed in to Pulse in this browser, the page asks before replacing them
 * (a participant's phone-style session would otherwise end in every tab).
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Box, Stack, Typography } from '@mui/material'
import { ThemeProvider } from '@mui/material/styles'
import { Link, useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faCircleInfo,
  faCircleNotch,
  faTriangleExclamation,
  type IconDefinition,
} from '@fortawesome/free-solid-svg-icons'
import { CobraPrimaryButton } from '@/theme/styledComponents'
import { cobraTheme } from '@/theme/cobraTheme'
import { getAccessToken } from '@/core/auth/tokenStore'
import { STAFF_LOGIN_PATH, STAFF_SIGN_ON_PATH } from '@/features/app-shell/constants'
import { completeSignIn, SIGNED_IN_PATH } from '../completeSignIn'
import { staffCadenceSignOn, StaffSignInError } from '../services/staffSignInService'

type View = 'confirm' | 'signing-in' | 'refused' | 'rate-limited' | 'unreachable'

const HEADINGS: Record<View, string> = {
  confirm: 'Replace the current sign-in?',
  'signing-in': 'Opening Pulse',
  refused: 'Pulse could not sign you in',
  'rate-limited': 'Too many sign-in attempts',
  unreachable: 'Pulse could not be reached',
}

const LINK_SX = { alignSelf: 'center', py: 1, color: 'text.primary' } as const

function viewForFailure(error: unknown): View {
  if (!(error instanceof StaffSignInError)) return 'unreachable'
  if (error.status === 401 || error.status === 400) return 'refused'
  return error.status === 429 ? 'rate-limited' : 'unreachable'
}

function Message({ icon, spin, children }: {
  readonly icon: IconDefinition
  readonly spin?: boolean
  readonly children: ReactNode
}) {
  return (
    <Stack direction="row" sx={{ alignItems: 'flex-start', gap: 1 }}>
      <Box component="span" sx={{ mt: '2px' }}>
        <FontAwesomeIcon icon={icon} spin={spin} aria-hidden />
      </Box>
      <Typography variant="body1">{children}</Typography>
    </Stack>
  )
}

function SignOnBody() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const [initialCode] = useState(() => window.location.hash.slice(1))
  const codeRef = useRef(initialCode)
  const inFlightRef = useRef(false)
  const mountedRef = useRef(false)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const [view, setView] = useState<View>(() => {
    if (initialCode === '') return 'refused'
    return getAccessToken() === null ? 'signing-in' : 'confirm'
  })

  // The guard makes StrictMode's second effect run, or a double click, a no-op.
  const exchange = useCallback(async () => {
    if (inFlightRef.current || codeRef.current === '') return
    inFlightRef.current = true
    setView('signing-in')
    try {
      const envelope = await staffCadenceSignOn(codeRef.current)
      codeRef.current = ''
      // Left while this was in flight: do not sign them in behind their back.
      if (!mountedRef.current) return
      completeSignIn(
        { token: envelope.token, refreshToken: envelope.refreshToken },
        { persist: false, navigate, queryClient },
      )
    } catch (error) {
      inFlightRef.current = false
      if (mountedRef.current) setView(viewForFailure(error))
    }
  }, [navigate, queryClient])

  const startsAtOnce = useRef(view === 'signing-in')
  useEffect(() => {
    mountedRef.current = true
    window.history.replaceState(window.history.state, '', STAFF_SIGN_ON_PATH)
    if (startsAtOnce.current) {
      startsAtOnce.current = false
      void exchange()
    }
    return () => {
      mountedRef.current = false
    }
  }, [exchange])

  useEffect(() => {
    headingRef.current?.focus()
  }, [view])

  return (
    <Stack sx={{ gap: 2 }}>
      <Typography variant="h5" component="h1" tabIndex={-1} ref={headingRef}>
        {HEADINGS[view]}
      </Typography>

      {view === 'confirm' ? (
        <>
          <Message icon={faCircleInfo}>
            Someone is already signed in to Pulse in this browser. Continuing signs them out and
            signs you in from Cadence.
          </Message>
          <CobraPrimaryButton onClick={() => void exchange()}>Continue</CobraPrimaryButton>
          <Box component={Link} to={SIGNED_IN_PATH} replace sx={LINK_SX}>
            Keep the current sign-in
          </Box>
        </>
      ) : null}

      {view === 'signing-in' ? (
        <Box role="status" aria-live="polite">
          <Message icon={faCircleNotch} spin>Signing you in from Cadence…</Message>
        </Box>
      ) : null}

      {view === 'refused' ? (
        <Box role="alert">
          <Message icon={faTriangleExclamation}>
            This sign-in has expired or was already used. Go back to Cadence and choose Open in
            Pulse again, or sign in to Pulse here.
          </Message>
        </Box>
      ) : null}

      {view === 'rate-limited' ? (
        <Box role="alert">
          <Message icon={faTriangleExclamation}>
            Wait a minute, then go back to Cadence and choose Open in Pulse again.
          </Message>
        </Box>
      ) : null}

      {view === 'unreachable' ? (
        <>
          <Box role="alert">
            <Message icon={faTriangleExclamation}>
              Check your connection and try again. If that does not work, go back to Cadence and
              choose Open in Pulse again.
            </Message>
          </Box>
          <CobraPrimaryButton onClick={() => void exchange()}>Try again</CobraPrimaryButton>
        </>
      ) : null}

      {view === 'refused' || view === 'rate-limited' || view === 'unreachable' ? (
        <Box component={Link} to={STAFF_LOGIN_PATH} sx={LINK_SX}>
          Go to staff sign-in
        </Box>
      ) : null}
    </Stack>
  )
}

/** The page. See the module header. */
export function StaffCadenceSignOnPage() {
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
        <Box sx={{ width: '100%', maxWidth: 400 }}>
          <SignOnBody />
        </Box>
      </Box>
    </ThemeProvider>
  )
}
