/**
 * features/controller/portalSetup/PortalChannelOffNotice.tsx
 * ---------------------------------------------------------------------------
 * Says so when this exercise's Portal channel is off, on the staff screens that shape the portal
 * (Portal setup, the Top Stories board). Their changes still save, but no participant can open the
 * portal until a planner turns the channel on in Exercise Settings, so without this a controller
 * could curate a page nobody sees. Shown only once the channel list has loaded and lacks `portal`;
 * while loading or unreadable it shows nothing (the module rows already say when status is
 * unknown). Not a live region (it would speak on every load); `role="note"` gives it semantics
 * without announcing it. On the board it also says what a pin still does with Portal off: while
 * News is on, `featured` makes each outlet's home lead with its newest pinned story
 * (`news/home/homeModel.ts`; rank is not used there).
 * STAFF world: icon plus text, never colour only.
 */

import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCircleInfo } from '@fortawesome/free-solid-svg-icons'
import { useEnabledChannelIds } from './usePortalSetup'

export interface PortalChannelOffNoticeProps {
  /** Which screen: Portal setup (only the portal reads it) or the Top Stories board. */
  readonly surface: 'setup' | 'board'
}

export function PortalChannelOffNotice({ surface }: PortalChannelOffNoticeProps) {
  const channels = useEnabledChannelIds()
  if (!channels.data || channels.data.includes('portal')) return null
  return (
    <Box
      role="note"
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
        {' Participants cannot open it until a planner turns Portal on in Exercise Settings. '}
        {surface === 'setup'
          ? 'Changes here are saved and show once Portal is on.'
          : channels.data.includes('news')
            ? 'Pins still apply now: each News outlet\'s home leads with its newest pinned story. '
              + 'Pin order only matters on the portal.'
            : 'News is off too, so pins change nothing participants see until a planner turns '
              + 'Portal or News on.'}
      </Box>
    </Box>
  )
}
