/**
 * features/evaluator/components/TimelineExplorer.tsx
 * ---------------------------------------------------------------------------
 * The evaluator timeline (D6-004, EVL-001/002; evaluation-timeline story 06): filters and a live,
 * newest-first list of everything the exercise's history holds. STAFF world (COBRA), read-only
 * (COR-013).
 *
 *  - Real and mock builds render through this one path (`useTimelineEvents`). Mock builds pass
 *    `mockTools` to add the STORYLINE filter, bookmarks and "View in situ".
 *  - While the list is scrolled or holds focus, arrivals wait behind "N new" (`useHeldArrivals`)
 *    and are announced politely; focus and scroll do not move.
 *  - Loading, empty, nothing-matches and failed are separate states; a failed read keeps the rows
 *    already loaded.
 *  - Exercise isolation (XC-001): the whole view is keyed by exercise id, so filters, held rows
 *    and data all start over when the session's exercise changes.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Box, Button, IconButton, Stack, Tooltip, Typography } from '@mui/material'
import { visuallyHidden } from '@mui/utils'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faArrowRight, faArrowUp, faFlag } from '@fortawesome/free-solid-svg-icons'
import { CobraSecondaryButton } from '@/theme/styledComponents'
import { useExerciseContext } from '@/core/exerciseContext'
import { formatScenarioTime } from '@/core/clock'
import { zonedLocalToInstant } from '@/features/controller/content/zonedTime'
import { cobraTheme } from '@/theme/cobraTheme'
import { useTimelineEvents } from '../hooks/useTimelineEvents'
import type { TimelineQuery, TimelineRow } from '../services/timelineService'
import { offeredWorldChannel } from '../offeredWorldChannels'
import type { WorldChannel } from '../types'
import { TimelineFilterBar, type StorylineFilter } from './timeline/TimelineFilterBar'
import { INITIAL_TIMELINE_FILTERS, type TimelineFilterState } from './timeline/timelineFilterState'
import { TimelineRowItem } from './timeline/TimelineRowItem'
import { useHeldArrivals } from './timeline/useHeldArrivals'

export const TIMELINE_SEARCH_DEBOUNCE_MS = 300

/** The D6 features that exist only on mock data. */
export interface TimelineMockTools {
  storyline: StorylineFilter
  onBookmark: (anchor: string) => void
  onViewInSitu: (t: number, channel: WorldChannel) => void
}

export interface TimelineExplorerProps {
  mockTools?: TimelineMockTools
}

function useDebounced(value: string, delayMs: number): string {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delayMs)
    return () => window.clearTimeout(timer)
  }, [value, delayMs])
  return debounced
}

/** The typed range in the exercise zone, as inclusive ISO bounds (the To minute included). */
function rangeBounds(from: string, to: string, timeZone: string): { from?: string; to?: string } {
  const start = from === '' ? null : zonedLocalToInstant(from, timeZone)
  const end = to === '' ? null : zonedLocalToInstant(to, timeZone)
  return {
    ...(start ? { from: start.toISOString() } : {}),
    ...(end ? { to: new Date(end.getTime() + 59_999).toISOString() } : {}),
  }
}

function MockRowActions({ row, timeZone, tools }: {
  row: TimelineRow
  timeZone: string
  tools: TimelineMockTools
}) {
  const extras = row.mock
  if (!extras) return null
  return (
    <Stack direction="row" sx={{ gap: 0.75, alignItems: 'center' }}>
      <Tooltip title="Bookmark (B)">
        <IconButton
          size="small"
          aria-label={`Bookmark ${row.actorName}`}
          onClick={() => tools.onBookmark(
            `${row.actorName} · ${formatScenarioTime(row.scenarioTime, timeZone)}`,
          )}
          sx={{ border: '1px solid #c4c4c4', borderRadius: '6px' }}
        >
          <FontAwesomeIcon icon={faFlag} size="2xs" />
        </IconButton>
      </Tooltip>
      <Button
        size="small"
        onClick={() => tools.onViewInSitu(extras.t, offeredWorldChannel(extras.replayChannel))}
        title="Open Replay at this moment — see it as participants did (EVL-002)"
        endIcon={<FontAwesomeIcon icon={faArrowRight} size="2xs" />}
        sx={{
          border: '1px solid #b9c7d8',
          borderRadius: '6px',
          color: '#1e3a5f',
          fontWeight: 600,
          fontSize: 10.5,
          whiteSpace: 'nowrap',
        }}
      >
        View in situ
      </Button>
    </Stack>
  )
}

function TimelineView({ mockTools }: TimelineExplorerProps) {
  const { timeZone } = useExerciseContext()
  const [filters, setFilters] = useState<TimelineFilterState>(INITIAL_TIMELINE_FILTERS)
  const search = useDebounced(filters.search.trim(), TIMELINE_SEARCH_DEBOUNCE_MS)

  const query = useMemo<TimelineQuery>(() => ({
    channel: filters.channel,
    origin: filters.origin,
    includeNoise: filters.includeNoise,
    ...rangeBounds(filters.from, filters.to, timeZone),
    ...(search !== '' ? { q: search } : {}),
  }), [
    filters.channel, filters.origin, filters.includeNoise, filters.from, filters.to,
    search, timeZone,
  ])

  const {
    feed, isLoading, isError, retry, loadEarlier, isLoadingEarlier, isEarlierError,
  } = useTimelineEvents(query)

  const listRef = useRef<HTMLDivElement>(null)
  const [scrolled, setScrolled] = useState(false)
  const [focused, setFocused] = useState(false)
  const { visible, pending, release, announcement } = useHeldArrivals(
    feed, JSON.stringify(query), scrolled || focused,
  )

  const storyline = mockTools?.storyline.value
  const rows = storyline === undefined || storyline === 'All'
    ? visible
    : visible.filter(row => row.mock?.storyline === storyline)

  const isFiltered = filters.channel.length > 0 || filters.origin.length > 0
    || query.from !== undefined || query.to !== undefined || query.q !== undefined
    || (storyline !== undefined && storyline !== 'All')

  const toTop = () => {
    if (listRef.current) listRef.current.scrollTop = 0
    setScrolled(false)
  }

  const showNew = () => {
    release()
    toTop()
    // The button is about to disappear: hand focus to the list, never to <body>.
    listRef.current?.focus({ preventScroll: true })
  }

  const changeFilters = (next: TimelineFilterState) => {
    setFilters(next)
    toTop()
  }

  const loadMore = async () => {
    listRef.current?.focus({ preventScroll: true })
    await loadEarlier()
  }

  return (
    <Stack sx={{ gap: 1.5 }}>
      <TimelineFilterBar
        value={filters}
        onChange={changeFilters}
        timeZone={timeZone}
        storyline={mockTools && {
          value: mockTools.storyline.value,
          onChange: name => {
            mockTools.storyline.onChange(name)
            toTop()
          },
        }}
      />

      {isError && (
        <Alert
          severity="error"
          action={<CobraSecondaryButton size="small" onClick={retry}>Retry</CobraSecondaryButton>}
        >
          {feed
            ? 'Could not refresh the timeline. The rows below may be out of date.'
            : 'Could not read the timeline.'}
        </Alert>
      )}

      {/* Fixed height, so the "N new" button appearing never shifts the list. */}
      <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between', minHeight: 40 }}>
        <Typography
          sx={{
            font: '600 10.5px ui-monospace,Menlo,monospace',
            color: cobraTheme.palette.text.muted,
          }}
        >
          {feed ? `${rows.length} ${rows.length === 1 ? 'EVENT' : 'EVENTS'} LOADED` : ''}
        </Typography>
        {pending > 0 && (
          <CobraSecondaryButton
            size="small"
            onClick={showNew}
            startIcon={<FontAwesomeIcon icon={faArrowUp} />}
          >
            {`${pending} new`}
          </CobraSecondaryButton>
        )}
      </Stack>

      <Box role="status" data-testid="timeline-announcer" sx={visuallyHidden}>
        <span key={announcement.id}>{announcement.text}</span>
      </Box>

      <Box
        ref={listRef}
        role="region"
        aria-label="Timeline events"
        aria-busy={isLoading}
        tabIndex={0}
        onScroll={e => setScrolled(e.currentTarget.scrollTop > 4)}
        onFocus={() => setFocused(true)}
        onBlur={e => {
          // Switching window leaves the element focused: keep holding.
          const list = e.currentTarget
          if (list.contains(e.relatedTarget) || list.contains(document.activeElement)) return
          setFocused(false)
        }}
        sx={{
          bgcolor: '#fff',
          border: '1px solid #dcdcdc',
          borderRadius: '10px',
          overflow: 'auto',
          maxHeight: 'max(320px, calc(100vh - 320px))',
          '&:focus-visible': { outline: '2px solid #1e3a5f', outlineOffset: 2 },
        }}
      >
        {isLoading && <Typography sx={{ p: 2, fontSize: 13 }}>Loading the timeline…</Typography>}
        {feed && rows.length === 0 && pending === 0 && (
          <Typography sx={{ p: 2, fontSize: 13 }}>
            {isFiltered
              ? 'No events match these filters.'
              : 'No events in this exercise yet.'}
          </Typography>
        )}
        <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
          {rows.map(row => (
            <TimelineRowItem
              key={row.id}
              row={row}
              timeZone={timeZone}
              actions={mockTools && (
                <MockRowActions row={row} timeZone={timeZone} tools={mockTools} />
              )}
            />
          ))}
        </Box>
        {feed?.nextBefore && (
          <Stack sx={{ alignItems: 'center', gap: 0.75, p: 1.25 }}>
            {isEarlierError && (
              <Typography role="alert" sx={{ fontSize: 12, color: '#b3261e' }}>
                Could not load earlier events. Try again.
              </Typography>
            )}
            {/* aria-disabled, not disabled: a disabled button would drop focus. */}
            <CobraSecondaryButton
              size="small"
              aria-disabled={isLoadingEarlier}
              onClick={() => void loadMore()}
            >
              {isLoadingEarlier ? 'Loading…' : 'Load earlier'}
            </CobraSecondaryButton>
          </Stack>
        )}
      </Box>
    </Stack>
  )
}

export function TimelineExplorer({ mockTools }: TimelineExplorerProps) {
  const { exerciseId } = useExerciseContext()
  return <TimelineView key={exerciseId} mockTools={mockTools} />
}
