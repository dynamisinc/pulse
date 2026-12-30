/**
 * features/weather/staff/timeline/WeatherTimelineRoute.tsx
 * ---------------------------------------------------------------------------
 * The page for the staff weather timeline: `StaffShellFrame` (COBRA) around
 * `WeatherTimelinePanel`, mirroring `WeatherZoneAdminRoute`. The staff route registry mounts it as
 * `weather-timeline` at `/staff/weather-timeline`. No nested `ExerciseContextProvider`.
 * STAFF world.
 */

import { Box } from '@mui/material'
import { StaffShellFrame } from '@/features/staffShell/StaffShellFrame'
import { StaffHeader } from '@/features/staffShell/components/StaffHeader'
import { Toolstrip } from '@/features/staffShell/components/Toolstrip'
import { ToolstripProvider } from '@/features/staffShell/toolRegistry'
import { WeatherTimelinePanel } from './WeatherTimelinePanel'

export function WeatherTimelineRoute() {
  return (
    <ToolstripProvider>
      <StaffShellFrame header={<StaffHeader surfaceName="Weather timeline" />} toolstrip={<Toolstrip />}>
        <Box sx={{ p: 2, maxWidth: 1100, mx: 'auto', width: '100%' }}>
          <WeatherTimelinePanel />
        </Box>
      </StaffShellFrame>
    </ToolstripProvider>
  )
}
