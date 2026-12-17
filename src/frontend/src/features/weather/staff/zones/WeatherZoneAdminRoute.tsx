/**
 * features/weather/staff/zones/WeatherZoneAdminRoute.tsx
 * ---------------------------------------------------------------------------
 * A standalone page for the zone admin: `StaffShellFrame` (COBRA) around `ZoneAdminPanel`, modelled
 * on `ContentAuthoringRoute`. It is NOT registered: the staff route registry is orchestrator-owned.
 * The one entry to add (see story 13's delivery notes) points `element` at this component; the
 * panel itself already works without it through `ZoneAdminDialog`. STAFF world.
 */

import { Box } from '@mui/material'
import { StaffShellFrame } from '@/features/staffShell/StaffShellFrame'
import { StaffHeader } from '@/features/staffShell/components/StaffHeader'
import { Toolstrip } from '@/features/staffShell/components/Toolstrip'
import { ToolstripProvider } from '@/features/staffShell/toolRegistry'
import { ZoneAdminPanel } from './ZoneAdminPanel'

export function WeatherZoneAdminRoute() {
  return (
    <ToolstripProvider>
      <StaffShellFrame header={<StaffHeader surfaceName="Weather zones" />} toolstrip={<Toolstrip />}>
        <Box sx={{ p: 2, maxWidth: 900 }}>
          <ZoneAdminPanel />
        </Box>
      </StaffShellFrame>
    </ToolstripProvider>
  )
}
