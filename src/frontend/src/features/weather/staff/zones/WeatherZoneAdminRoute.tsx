/**
 * features/weather/staff/zones/WeatherZoneAdminRoute.tsx
 * ---------------------------------------------------------------------------
 * The standalone page for the zone admin: `StaffShellFrame` (COBRA) around `ZoneAdminPanel`,
 * modelled on `ContentAuthoringRoute`. The staff route registry mounts it as `weather-zones` at
 * `/staff/weather-zones` (any assigned staff role may open it; only a controller sees the write
 * controls). The same panel also opens in a dialog from the editors' "add a zone first" prompt
 * (`ZoneAdminDialog`). STAFF world.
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
