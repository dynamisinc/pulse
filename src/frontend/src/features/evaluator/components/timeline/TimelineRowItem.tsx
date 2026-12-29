/**
 * features/evaluator/components/timeline/TimelineRowItem.tsx
 * ---------------------------------------------------------------------------
 * One timeline row (story 06). STAFF world (COBRA), read-only.
 *
 *  - Primary time is SCENARIO time in the exercise zone (`formatScenarioTime`, COR-053); wall
 *    time is secondary and labelled "Wall". PRE-START / SETUP say the time is not exercise time.
 *  - Retracted / taken down / edited: word + icon + colour, never colour alone (NFR-001); the
 *    original text stays visible.
 *  - A `takedown` row with a server record names its category in words (story 07).
 *  - All text is rendered as React text, never as HTML (NFR-004).
 */

import { memo, type ReactNode } from 'react'
import { Box, Chip, Stack, Tooltip, Typography } from '@mui/material'
import { visuallyHidden } from '@mui/utils'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import type { IconDefinition } from '@fortawesome/fontawesome-svg-core'
import {
  faBan,
  faHourglassStart,
  faKeyboard,
  faPaperclip,
  faPenToSquare,
  faPhone,
  faRotateLeft,
  faWrench,
} from '@fortawesome/free-solid-svg-icons'
import { formatScenarioTime } from '@/core/clock'
import { formatWall } from '@/features/controller/content/zonedTime'
import { TAKEDOWN_CATEGORIES } from '@/features/controller/services/takedownCategories'
import { cobraTheme } from '@/theme/cobraTheme'
import type {
  TimelineRow,
  TimelineRowChannel,
  TimelineRowKind,
} from '../../services/timelineService'
import { actorLabel } from './actorLabel'
import { CHANNEL_CHIP_WORD } from './timelineFilterState'

const CHANNEL_PALETTE: Record<TimelineRowChannel, { bg: string; fg: string }> = {
  social: { bg: '#eef3f9', fg: '#1e3a5f' },
  news: { bg: '#fdf3e3', fg: '#8a5300' },
  press: { bg: '#eef7f0', fg: '#256b43' },
  weather: { bg: '#e8f4f6', fg: '#14606b' },
  system: { bg: '#efeaf7', fg: '#5b4a7a' },
}

const KIND_WORD: Record<TimelineRowKind, string> = {
  post: 'POST',
  reply: 'REPLY',
  takedown: 'TAKEDOWN',
  content_published: 'PUBLISHED',
  content_revised: 'REVISION',
  content_retracted: 'RETRACTION',
  alert_issued: 'ALERT ISSUED',
  alert_cleared: 'ALERT CLEARED',
  alert_expired: 'ALERT EXPIRED',
  inject_fired: 'INJECT FIRED',
}

const DANGER = '#b3261e'
const AMBER = '#8a5300'
const NEUTRAL = '#4a4f55'

/** `hint` is always in the text for screen readers; `note` is the short form shown to all. */
function Label({ icon, word, color, hint, note }: {
  icon: IconDefinition
  word: string
  color: string
  hint: string
  note?: string
}) {
  return (
    <Tooltip title={hint} describeChild>
      <Stack
        direction="row"
        component="span"
        sx={{
          alignItems: 'center',
          gap: 0.5,
          color,
          border: `1px solid ${color}`,
          borderRadius: '4px',
          px: 0.75,
          fontSize: 10,
          fontWeight: 800,
          letterSpacing: '.06em',
          lineHeight: '18px',
        }}
      >
        <FontAwesomeIcon icon={icon} aria-hidden="true" />
        <span>{word}</span>
        {note !== undefined && <span aria-hidden="true">{`· ${note}`}</span>}
        <Box component="span" sx={visuallyHidden}>{`: ${hint}`}</Box>
      </Stack>
    </Tooltip>
  )
}

export interface TimelineRowItemProps {
  row: TimelineRow
  timeZone: string
  /** Mock builds only: the D6 row actions (bookmark, View in situ). */
  actions?: ReactNode
}

export const TimelineRowItem = memo(function TimelineRowItem({
  row,
  timeZone,
  actions,
}: TimelineRowItemProps) {
  const palette = CHANNEL_PALETTE[row.channel] ?? CHANNEL_PALETTE.system
  const { flags } = row
  const takenDown = flags.takenDown || row.kind === 'takedown'
  const retracted = flags.retracted || row.kind === 'content_retracted'
  const handle = row.personaHandle ? `@${row.personaHandle}` : null
  const categoryLabel = row.kind === 'takedown'
    ? TAKEDOWN_CATEGORIES.find(option => option.value === row.takedownCategory)?.label
    : undefined

  return (
    <Box
      component="li"
      data-testid={`timeline-row-${row.id}`}
      sx={{
        display: 'grid',
        // One column on a narrow screen or at high zoom (WCAG 1.4.10 reflow).
        gridTemplateColumns: { xs: 'minmax(0,1fr)', md: '168px 76px minmax(0,1fr) auto' },
        gap: 1.5,
        alignItems: 'start',
        px: 2,
        py: '11px',
        borderBottom: '1px solid #eceff2',
        bgcolor: row.mock?.dial ? '#fffaf0' : 'transparent',
      }}
    >
      <Stack sx={{ gap: 0.25 }}>
        <Typography
          data-testid="timeline-scenario-time"
          sx={{ font: '700 11px ui-monospace,Menlo,monospace', color: '#1a1a1a' }}
        >
          {formatScenarioTime(row.scenarioTime, timeZone)}
        </Typography>
        {row.wallClockTime !== null && (
          <Typography
            data-testid="timeline-wall-time"
            sx={{
              font: '500 9.5px ui-monospace,Menlo,monospace',
              color: cobraTheme.palette.text.muted,
            }}
          >
            {`Wall ${formatWall(row.wallClockTime)}`}
          </Typography>
        )}
      </Stack>
      <Box>
        <Chip
          label={CHANNEL_CHIP_WORD[row.channel] ?? String(row.channel).toUpperCase()}
          size="small"
          sx={{
            fontWeight: 800,
            fontSize: 9,
            borderRadius: '5px',
            height: 20,
            bgcolor: palette.bg,
            color: palette.fg,
          }}
        />
      </Box>
      <Box sx={{ minWidth: 0 }}>
        <Stack direction="row" sx={{ alignItems: 'center', gap: 0.75, flexWrap: 'wrap' }}>
          <Typography sx={{ fontSize: 10, fontWeight: 800, letterSpacing: '.06em', color: NEUTRAL }}>
            {row.mock?.tag ?? KIND_WORD[row.kind] ?? String(row.kind).toUpperCase()}
          </Typography>
          <Typography sx={{ fontSize: 12, fontWeight: 700 }}>{actorLabel(row)}</Typography>
          {handle && (
            <Typography sx={{ fontSize: 11, color: cobraTheme.palette.text.muted }}>
              {handle}
            </Typography>
          )}
          {row.actingHumanName && (
            <Tooltip title="Acting human behind this account (COR-018)" describeChild>
              <Chip
                icon={<FontAwesomeIcon icon={faKeyboard} size="2xs" />}
                label={(
                  <>
                    <Box component="span" sx={visuallyHidden}>Acting human: </Box>
                    <span>{row.actingHumanName}</span>
                  </>
                )}
                size="small"
                sx={{
                  fontWeight: 600,
                  fontSize: 10,
                  height: 20,
                  color: '#1e3a5f',
                  bgcolor: '#eef3f9',
                  border: '1px solid #b9c7d8',
                }}
              />
            </Tooltip>
          )}
          {row.mock?.offPlatform && (
            <Label
              icon={faPhone}
              word="OFF-PLATFORM · CTL-026"
              color="#5b4a7a"
              hint="Response made outside Pulse"
            />
          )}
          <Typography
            sx={{
              font: '600 9.5px ui-monospace,Menlo,monospace',
              color: cobraTheme.palette.text.muted,
            }}
          >
            {String(row.origin).toUpperCase()}
          </Typography>
          {flags.preStart && (
            <Label
              icon={faHourglassStart}
              word="PRE-START"
              color={AMBER}
              hint="Before the exercise first went live: the time shown is not exercise time"
              note="time shown is not exercise time"
            />
          )}
          {flags.setup && (
            <Label
              icon={faWrench}
              word="SETUP"
              color={NEUTRAL}
              hint="Set-up content with deliberately backdated history"
              note="authored as setup history"
            />
          )}
          {takenDown && (
            <Label
              icon={faBan}
              word="TAKEN DOWN"
              color={DANGER}
              hint="Removed from the participant world; original text shown"
              note="removed from participants' view"
            />
          )}
          {retracted && (
            <Label
              icon={faRotateLeft}
              word="RETRACTED"
              color={DANGER}
              hint="Retracted; original text shown"
              note="withdrawn after publication"
            />
          )}
          {flags.edited && (
            <Label
              icon={faPenToSquare}
              word="EDITED"
              color={AMBER}
              hint="Edited later; this is the text as first posted"
            />
          )}
          {flags.revised && (
            <Label
              icon={faPenToSquare}
              word="REVISED"
              color={AMBER}
              hint="Revised after publication"
            />
          )}
        </Stack>
        <Typography
          sx={{
            fontSize: 12,
            lineHeight: 1.5,
            mt: 0.25,
            whiteSpace: 'pre-wrap',
            overflowWrap: 'anywhere',
          }}
        >
          {row.text}
        </Typography>
        {categoryLabel !== undefined && (
          <Typography sx={{ fontSize: 11, fontWeight: 700, color: NEUTRAL, mt: 0.25 }}>
            {`Category: ${categoryLabel}`}
          </Typography>
        )}
        {row.mediaCount !== null && row.mediaCount > 0 && (
          <Typography sx={{ fontSize: 10.5, color: cobraTheme.palette.text.muted }}>
            <FontAwesomeIcon icon={faPaperclip} aria-hidden="true" />
            {` ${row.mediaCount} ${row.mediaCount === 1 ? 'attachment' : 'attachments'}`}
          </Typography>
        )}
      </Box>
      <Box>{actions}</Box>
    </Box>
  )
})
