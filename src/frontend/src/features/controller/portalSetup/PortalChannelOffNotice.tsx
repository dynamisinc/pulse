/**
 * features/controller/portalSetup/PortalChannelOffNotice.tsx
 * ---------------------------------------------------------------------------
 * Says so when this exercise's Portal channel is off, on the staff screens that shape the portal
 * (Portal setup, the Top Stories board). Their changes still save, but no participant can open the
 * portal until a planner turns the channel on in Exercise Settings, so without this a controller
 * could curate a page nobody sees. Shown only once the channel list has loaded and lacks `portal`;
 * while loading or unreadable it shows nothing (the module rows already say when status is
 * unknown). STAFF world: icon plus text, never colour only.
 */

import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCircleInfo } from '@fortawesome/free-solid-svg-icons'
import { useEnabledChannelIds } from './usePortalSetup'

export function PortalChannelOffNotice() {
  const channels = useEnabledChannelIds()
  if (!channels.data || channels.data.includes('portal')) return null
  return (
    <Box
      data-testid="portal-channel-off"
      sx={{
        display: 'flex',
        alignItems: 'flex-start',
        gap: 1,
        border: 1,
        borderColor: 'divider',
        borderRadius: 1,
        bgcolor: 'action.hover',
        px: 1.5,
        py: 1,
        fontSize: 14,
      }}
    >
      <FontAwesomeIcon icon={faCircleInfo} aria-hidden="true" style={{ marginTop: 3 }} />
      <Box>
        <Box component="strong">Portal is off for this exercise.</Box>
        {' Participants cannot open it. Changes here are saved and show once a planner turns '}
        {'Portal on in Exercise Settings.'}
      </Box>
    </Box>
  )
}
