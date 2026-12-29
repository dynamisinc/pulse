/**
 * features/controller/directMessages/DirectMessagesRoute.tsx
 * ---------------------------------------------------------------------------
 * The route-level component the staff registry mounts at `/staff/messages` (story 05). STAFF
 * world: `StaffShellFrame` mounts the COBRA theme, header and toolstrip.
 *
 * DARK LAUNCH. The page is shown only once the staff list endpoint has answered. When the server
 * says the feature is off (404) or not for this session (401/403), a typed URL goes to the
 * role's default surface, as an unknown staff path does.
 */

import { Box, Typography } from '@mui/material'
import { Navigate } from 'react-router-dom'
import { useExerciseContext } from '@/core/exerciseContext'
import { StaffShellFrame } from '@/features/staffShell/StaffShellFrame'
import { StaffHeader } from '@/features/staffShell/components/StaffHeader'
import { Toolstrip } from '@/features/staffShell/components/Toolstrip'
import { ToolstripProvider } from '@/features/staffShell/toolRegistry'
import { CobraSecondaryButton } from '@/theme/styledComponents'
import { DirectMessagesPanel } from './DirectMessagesPanel'
import { useStaffDmAvailability } from './useStaffDmAvailability'

export function StaffDirectMessagesRoute() {
  // Keyed by exercise: a switch must not carry an open conversation or a draft across.
  const { exerciseId } = useExerciseContext()
  const { status, retry } = useStaffDmAvailability()
  if (status === 'unavailable') return <Navigate to="/staff" replace />

  return (
    <ToolstripProvider>
      <StaffShellFrame
        header={<StaffHeader surfaceName="Direct messages" />}
        toolstrip={<Toolstrip />}
      >
        {status === 'available' && <DirectMessagesPanel key={exerciseId} />}
        {status === 'resolving' && (
          <Typography role="status" sx={{ p: 2 }}>Loading direct messages…</Typography>
        )}
        {status === 'error' && (
          <Box sx={{ p: 2 }}>
            <Typography role="alert" sx={{ mb: 1, fontWeight: 600 }}>
              Direct messages could not be loaded.
            </Typography>
            <CobraSecondaryButton onClick={retry}>Try again</CobraSecondaryButton>
          </Box>
        )}
      </StaffShellFrame>
    </ToolstripProvider>
  )
}
