/**
 * features/controller/directMessages/parts.tsx
 * ---------------------------------------------------------------------------
 * Small shared pieces of the staff DM page (STAFF world, COBRA). Every state is an icon AND
 * words, never colour alone (NFR-001). Times are labelled: scenario time (the exercise zone)
 * first, wall clock second.
 */

import { Box, Stack, Typography } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import type { IconDefinition } from '@fortawesome/fontawesome-svg-core'
import { faHeadset, faReply, faUser, faUserLock } from '@fortawesome/free-solid-svg-icons'
import { formatScenarioTime } from '@/core/clock'
import { formatWall } from '@/features/controller/content/zonedTime'
import { VerifiedMark } from '@/features/social/components/VerifiedMark'
import { originLabel } from './dmModel'
import type { StaffDmPersona } from './types'

export function Tag({ icon, label, color }: {
  icon: IconDefinition
  label: string
  color: string
}) {
  return (
    <Stack
      component="span"
      direction="row"
      sx={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 0.5,
        color,
        border: '1px solid',
        borderColor: 'currentColor',
        borderRadius: '4px',
        px: 0.75,
        fontSize: 10.5,
        fontWeight: 800,
        lineHeight: '18px',
        whiteSpace: 'nowrap',
      }}
    >
      <FontAwesomeIcon icon={icon} aria-hidden="true" />
      <span>{label}</span>
    </Stack>
  )
}

export function NeedsReplyTag() {
  return <Tag icon={faReply} label="Needs reply" color="notifications.warningText" />
}

export function HeldTag() {
  return <Tag icon={faUserLock} label="Participant-held" color="buttonPrimary.main" />
}

export function OriginTag({ origin }: { origin: string }) {
  const staff = origin === 'controller-as-persona'
  return (
    <Tag
      icon={staff ? faHeadset : faUser}
      label={originLabel(origin)}
      color={staff ? 'info.dark' : 'text.secondary'}
    />
  )
}

export function PersonaName({ persona }: { persona: StaffDmPersona }) {
  return (
    <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5 }}>
      <Box component="span" sx={{ fontWeight: 700 }}>{persona.displayName}</Box>
      {persona.verified && <VerifiedMark />}
      <Box component="span" sx={{ color: 'text.muted', fontWeight: 400 }}>{`@${persona.handle}`}</Box>
    </Box>
  )
}

export function Times({ scenarioTime, wallClockTime, timeZone }: {
  scenarioTime: string
  wallClockTime: string
  timeZone: string
}) {
  return (
    <Typography
      component="span"
      sx={{ display: 'block', font: '500 10.5px ui-monospace,Menlo,monospace', color: 'text.muted' }}
    >
      {`Scenario ${formatScenarioTime(scenarioTime, timeZone)} · Wall ${formatWall(wallClockTime)}`}
    </Typography>
  )
}
