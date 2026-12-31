/**
 * features/weather/staff/timeline/WeatherTimelinePanel.tsx
 * ---------------------------------------------------------------------------
 * The staff weather timeline (weather story 12, #763; WX-002/003): what weather plays out in each
 * zone and when, with a "Now" divider on the exercise clock. STAFF world (COBRA). It reads story
 * 05's timeline and edits nothing: each row links into Channel content, and "Add item at…" (per
 * zone, or on the empty list) opens a new draft there.
 *
 * KEYBOARD. Every row is focusable; Up / Down move between rows, Enter opens the focused row.
 * ACCESS. Each zone is a labelled region; one polite live region announces new publishes,
 * coalesced. READ-ONLY roles get no mutating control (`useCanWriteChannelContent()`; the server enforces).
 */

import { useId, useState, type KeyboardEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCirclePause, faKeyboard, faPlus, faRotateRight } from '@fortawesome/free-solid-svg-icons'
import { formatScenarioTime } from '@/core/clock'
import { useExerciseContext } from '@/core/exerciseContext'
import { isScheduledPublishOffered } from '@/core/config/offeredFeatures'
import { offeredNewDraftKinds } from '@/features/controller/content/newDraftLink'
import { useCanWriteChannelContent } from '@/features/controller/access'
import { ContentButton } from '@/features/controller/content/ContentButton'
import { CONTENT_AUTHORING_ROUTE } from '@/features/controller/content/routeMeta'
import { useStaffZones } from '../hooks/useStaffZones'
import { AddItemDialog } from './AddItemDialog'
import { groupByZone, nowIndex, supersededText, type TimelineGroup } from './timelineModel'
import { TimelineRow } from './TimelineRow'
import { useTimelineClock } from './useTimelineClock'
import { useWeatherTimeline, type TimelineStreamOptions } from './useWeatherTimeline'

export interface WeatherTimelinePanelProps {
  /** Injectable stream plumbing (tests). */
  readonly stream?: TimelineStreamOptions
}

const NOTE_SX = { fontSize: 13, color: 'text.secondary' } as const
const KEY_SX = { fontSize: 11, border: '1px solid', borderColor: 'divider', borderRadius: '4px', px: 0.75 } as const
const HIDDEN_SX = { position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' } as const

function moveBetweenRows(event: KeyboardEvent<HTMLDivElement>): void {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[data-timeline-row]'))
  const index = rows.findIndex(row => row === event.target)
  if (index < 0) return
  event.preventDefault()
  rows[index + (event.key === 'ArrowDown' ? 1 : -1)]?.focus()
}

export function WeatherTimelinePanel({ stream }: WeatherTimelinePanelProps) {
  const canControl = useCanWriteChannelContent()
  const navigate = useNavigate()
  const { timeZone } = useExerciseContext()
  const timeline = useWeatherTimeline(stream)
  const zones = useStaffZones()
  const clock = useTimelineClock(timeline.data?.nowScenarioTime, timeline.refresh)
  const headingId = useId()
  // The open "Add item at…" dialog and the zone it was opened from, if any.
  const [adding, setAdding] = useState<{ readonly zone?: string } | null>(null)
  // "Add item at…" only leads to a Schedule time, so it goes when Schedule is switched off.
  const canAdd = canControl && isScheduledPublishOffered() && offeredNewDraftKinds().length > 0

  const items = timeline.data?.items ?? []
  // Zone names and order come from the zone read; if it fails, groups are named by slug.
  // Latched: a failed zone read that runs again (an invalidation of `weatherReadKey`, e.g. a zone
  // admin save, or an explicit refetch) goes back to "loading", and must not swap the list out
  // from under the reader (focus, scroll, an open follow-up).
  const [zonesSettled, setZonesSettled] = useState(false)
  if (!zonesSettled && zones.status !== 'loading') setZonesSettled(true)
  const groups = zonesSettled ? groupByZone(items, zones.zones ?? []) : []
  const open = (id: string): void => {
    const param = canControl ? 'item' : 'preview'
    navigate(`${CONTENT_AUTHORING_ROUTE.path}?${param}=${encodeURIComponent(id)}`)
  }

  const addButton = (label: string, testId: string, zone?: string) => (canAdd ? (
    <ContentButton
      icon={faPlus}
      label="Add item at…"
      ariaLabel={label}
      testId={testId}
      onClick={() => setAdding({ zone })}
    />
  ) : null)

  const renderGroup = (group: TimelineGroup, position: number) => {
    const id = `${headingId}-${position}`
    const divider = clock.now === null ? -1 : nowIndex(group.items, clock.now)
    const nowLine = clock.now === null ? null : (
      <Box
        component="li"
        key="now"
        data-testid="timeline-now"
        sx={{ display: 'flex', alignItems: 'center', gap: 1, fontSize: 12, fontWeight: 800, color: 'primary.main', '&::before, &::after': { content: '""', flex: 1, borderTop: '2px solid' } }}
      >
        {`Now · ${formatScenarioTime(clock.now, timeZone)}`}
      </Box>
    )
    const rows = group.items.map(item => (
      <TimelineRow
        key={item.id}
        item={item}
        superseded={item.supersededBy ? supersededText(item.supersededBy, items) : null}
        canControl={canControl}
        onOpen={open}
        onChanged={timeline.refresh}
      />
    ))
    if (nowLine !== null) rows.splice(divider, 0, nowLine)
    return (
      <Box component="section" key={group.key} aria-labelledby={id} data-testid="timeline-zone">
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, mb: 1, flexWrap: 'wrap' }}>
          <Box component="h2" id={id} sx={{ m: 0, fontSize: 16, fontWeight: 700 }}>{group.name}</Box>
          {/* The "No zone" group's key is empty. */}
          {addButton(`Add item at… (${group.name})`, 'timeline-add', group.key || undefined)}
        </Box>
        <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
          {rows}
        </Box>
      </Box>
    )
  }

  let body
  if (timeline.data === undefined) {
    body = timeline.loadFailed ? (
      <Box role="alert" data-testid="timeline-error" sx={{ display: 'flex', gap: 1, alignItems: 'center', fontSize: 14 }}>
        The weather timeline could not be loaded.
        <ContentButton icon={faRotateRight} label="Try again" onClick={() => void timeline.refetch()} testId="timeline-retry" />
      </Box>
    ) : <Box sx={NOTE_SX}>Loading the weather timeline…</Box>
  } else if (items.length === 0) {
    body = (
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, flexWrap: 'wrap' }}>
        <Box data-testid="timeline-empty" sx={NOTE_SX}>No weather items yet.</Box>
        {addButton('Add item at…', 'timeline-add')}
      </Box>
    )
  } else {
    body = zonesSettled ? groups.map(renderGroup) : <Box sx={NOTE_SX}>Loading zones…</Box>
  }

  return (
    <Box data-testid="weather-timeline" onKeyDown={moveBetweenRows} sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, flexWrap: 'wrap' }}>
        <Box component="h1" sx={{ m: 0, fontSize: 22, fontWeight: 800 }}>Weather timeline</Box>
        <Box sx={{ flex: 1 }} />
        <Box data-testid="timeline-hints" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75, ...NOTE_SX, fontSize: 12 }}>
          <FontAwesomeIcon icon={faKeyboard} aria-hidden="true" />
          <Box component="kbd" sx={KEY_SX}>↑ ↓</Box>
          <span>Move between rows</span>
          <Box component="kbd" sx={KEY_SX}>Enter</Box>
          <span>{canControl ? 'Open' : 'Preview'}</span>
        </Box>
      </Box>

      <Box role="status" aria-live="polite" data-testid="timeline-announcer" sx={HIDDEN_SX}>
        <span key={timeline.announcementSeq}>{timeline.announcement}</span>
      </Box>

      {timeline.data !== undefined && timeline.data.nowScenarioTime === null ? (
        <Box data-testid="timeline-not-started" sx={NOTE_SX}>The exercise clock has not started.</Box>
      ) : null}
      {clock.frozen ? (
        <Box data-testid="timeline-frozen" sx={{ display: 'flex', alignItems: 'center', gap: 0.75, fontSize: 13, fontWeight: 700 }}>
          <FontAwesomeIcon icon={faCirclePause} aria-hidden="true" />
          Clock frozen: scheduled items will not publish until it runs again.
        </Box>
      ) : null}
      {timeline.data?.truncated ? (
        <Box data-testid="timeline-truncated" sx={NOTE_SX}>
          Older forecasts and expired products are left out of this list.
        </Box>
      ) : null}
      {timeline.data !== undefined && timeline.isError ? (
        <Box role="alert" data-testid="timeline-stale" sx={{ fontSize: 13 }}>
          The timeline could not be refreshed. Showing the last list; trying again.
        </Box>
      ) : null}

      {body}

      {adding && canAdd ? (
        <AddItemDialog now={clock.now} zone={adding.zone} onClose={() => setAdding(null)} />
      ) : null}
    </Box>
  )
}
