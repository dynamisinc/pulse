/**
 * features/controller/portalSetup/PortalSetup.tsx
 * ---------------------------------------------------------------------------
 * PORTAL SETUP (exercise-portal story 16, #780; PRT-002, PRT-003, PRT-022): everything about the
 * portal that is not content: the masthead, which modules show and in what order, and the
 * Resources shelf; plus the one-press starter stories (story 21).
 * STAFF world: COBRA, FontAwesome, MUI 9 `sx`-only, desktop-first.
 *
 * Who may open it is decided by the staff route registry alone (controller and planner, matching
 * the server's `PlannerOrController` write filter), so both can edit everything here,
 * except that the starter stories are news and follow `useCanWriteChannelContent()`.
 *
 * No client telemetry: the server emits `portal_config_changed` (XC-004).
 *
 * Preview-as-participant (COR-041, story 24) is the route's: `PortalSetupRoute` stages it over this
 * page, which stays mounted. The form and the resource editor report unsaved input to it.
 */

import { Box } from '@mui/material'
import { PortalChannelOffNotice } from './PortalChannelOffNotice'
import { PortalSettingsForm } from './PortalSettingsForm'
import { ResourcesManager } from './ResourcesManager'
import { StarterStories } from './StarterStories'

export function PortalSetup() {
  return (
    <Box
      data-testid="portal-setup"
      sx={{ display: 'flex', flexDirection: 'column', gap: 3, p: 2, maxWidth: 1000, mx: 'auto', width: '100%' }}
    >
      <Box component="h1" sx={{ m: 0, fontSize: 22, fontWeight: 800 }}>Portal setup</Box>
      <PortalChannelOffNotice surface="setup" />
      <PortalSettingsForm />
      <ResourcesManager />
      <StarterStories />
    </Box>
  )
}
