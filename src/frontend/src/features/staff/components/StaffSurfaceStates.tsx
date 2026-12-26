/**
 * features/staff/components/StaffSurfaceStates.tsx
 * ---------------------------------------------------------------------------
 * What a staff surface shows while its code loads, and if it does not load.
 *
 * World: STAFF only. Both states mount `StaffShellFrame`, so the navy header is there from the
 * first paint and the page never looks like a participant view.
 */

import { type ReactNode } from 'react'
import { Box, Stack, Typography } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faSpinner } from '@fortawesome/free-solid-svg-icons'
import { StaffShellFrame } from '@/features/staffShell/StaffShellFrame'
import CobraStyles from '@/theme/CobraStyles'
import { CobraPrimaryButton } from '@/theme/styledComponents'

function StaffStateFrame({ children }: { readonly children: ReactNode }) {
  return (
    <StaffShellFrame header={<Box sx={{ height: '100%' }} />}>
      <Stack
        sx={{ alignItems: 'center', gap: 2, mt: 8, padding: CobraStyles.Padding.MainWindow }}
      >
        {children}
      </Stack>
    </StaffShellFrame>
  )
}

/** Shown while a staff surface's code loads. */
export function StaffSurfaceLoading() {
  return (
    <StaffStateFrame>
      <Stack
        role="status"
        direction="row"
        sx={{ alignItems: 'center', gap: 1.5 }}
      >
        <FontAwesomeIcon icon={faSpinner} spin aria-hidden />
        <Typography variant="body1">Loading…</Typography>
      </Stack>
    </StaffStateFrame>
  )
}

/** Shown when a staff surface's code did not load, for example with no connection. */
export function StaffSurfaceFailed({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <StaffStateFrame>
      <Stack role="alert" sx={{ alignItems: 'center', gap: 1 }}>
        <Typography variant="h5" component="h1" sx={{ fontWeight: 700 }}>
          This page did not load
        </Typography>
        <Typography variant="body1">Check your connection, then try again.</Typography>
      </Stack>
      <CobraPrimaryButton onClick={onRetry}>Try again</CobraPrimaryButton>
    </StaffStateFrame>
  )
}
