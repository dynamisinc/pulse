/**
 * features/controller/pressSettings/PressApprovalRoute.tsx
 * ---------------------------------------------------------------------------
 * The standalone staff page: `StaffShellFrame` (COBRA) around `PressApprovalPanel`, like the
 * weather zones page. The staff route registry mounts it as `press-approval` at
 * `/staff/press-approval`, only while Press is offered. STAFF world.
 */

import { Box } from '@mui/material'
import { StaffShellFrame } from '@/features/staffShell/StaffShellFrame'
import { StaffHeader } from '@/features/staffShell/components/StaffHeader'
import { Toolstrip } from '@/features/staffShell/components/Toolstrip'
import { ToolstripProvider } from '@/features/staffShell/toolRegistry'
import { PressApprovalPanel } from './PressApprovalPanel'

export function PressApprovalRoute() {
  return (
    <ToolstripProvider>
      <StaffShellFrame
        header={<StaffHeader surfaceName="Press approval" />}
        toolstrip={<Toolstrip />}
      >
        <Box sx={{ p: 2, maxWidth: 900 }}>
          <PressApprovalPanel />
        </Box>
      </StaffShellFrame>
    </ToolstripProvider>
  )
}
