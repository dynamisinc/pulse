/**
 * features/staffShell/components/SignedOutNotice.tsx
 * ---------------------------------------------------------------------------
 * When the server ends a staff sign-in (past its lifetime, or disabled), `core/services/api.ts`
 * drops the tokens but nothing told the person: each panel explained its own failed call in its own
 * words ("Lost contact with the server; retrying", "No live storyline"). This is the ONE plain
 * answer over the whole staff shell. It never navigates by itself, so typed text can be copied out
 * first. A page that never had a token (mock mode) shows nothing. STAFF world.
 */
import { useEffect, useRef, useState } from 'react'
import { Dialog, DialogActions, DialogContent, DialogTitle, Typography } from '@mui/material'
import { getAccessToken } from '@/core/auth/tokenStore'
import { staffSignOutPath } from '@/core/auth/staffSignInSlug'
import { CobraLinkButton, CobraPrimaryButton } from '@/theme/styledComponents'

const CHECK_MS = 3000

export function SignedOutNotice() {
  const hadToken = useRef(false)
  const [signedOut, setSignedOut] = useState(false)
  const [dismissed, setDismissed] = useState(false)

  useEffect(() => {
    const check = () => {
      const present = getAccessToken() !== null
      if (present) hadToken.current = true
      setSignedOut(!present && hadToken.current)
    }
    check()
    const timer = setInterval(check, CHECK_MS)
    return () => clearInterval(timer)
  }, [])

  return (
    <Dialog
      open={signedOut && !dismissed}
      role="alertdialog"
      maxWidth="xs"
      fullWidth
      aria-labelledby="staff-signed-out-title"
      aria-describedby="staff-signed-out-body"
    >
      <DialogTitle id="staff-signed-out-title" sx={{ fontSize: 18, fontWeight: 700 }}>
        You are signed out
      </DialogTitle>
      <DialogContent id="staff-signed-out-body">
        <Typography variant="body2">
          Your sign-in has ended, so nothing you do here reaches the exercise. The exercise itself is
          not affected. If you were writing something, close this and copy it first.
        </Typography>
      </DialogContent>
      <DialogActions sx={{ padding: '8px 20px 16px', gap: 1 }}>
        <CobraLinkButton type="button" onClick={() => setDismissed(true)}>
          Close and copy my text
        </CobraLinkButton>
        <CobraPrimaryButton
          type="button"
          autoFocus
          onClick={() => window.location.assign(staffSignOutPath())}
        >
          Sign in again
        </CobraPrimaryButton>
      </DialogActions>
    </Dialog>
  )
}
