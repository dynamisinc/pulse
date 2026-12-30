/**
 * features/evaluator/components/TimelineExplorer.tsx
 * ---------------------------------------------------------------------------
 * The evaluator timeline (D6-004, EVL-001/002; evaluation-timeline story 06): filters and a live,
 * newest-first list of everything the exercise's history holds. STAFF world (COBRA), read-only
 * (COR-013) except for one write: an evaluator's note (evaluator-tools story 02).
 *
 *  - Real and mock builds render through this one path (`useTimelineEvents`). Mock builds pass
 *    `mockTools` to add the STORYLINE filter, bookmarks and "View in situ".
 *  - While the list is scrolled, or focus is on it or on "N new", arrivals wait behind that
 *    button (`useHeldArrivals`) and are announced politely; focus and scroll do not move. The
 *    button never unmounts while it has focus. A gap reset waits behind the same button.
 *  - Evaluators get "Add note" on post rows (and B with focus in one) plus a toolbar button for
 *    a moment note; one popover, not a modal. Nobody else sees those or any note row. A saved
 *    note appears at once; focus returns to the control that opened the popover.
 *  - A control removed while focused (Retry, "Load earlier") hands focus to the list.
 *  - "All" channels means every OFFERED channel (`core/config/offeredFeatures`).
 *  - Loading, empty, nothing-matches and failed are separate states; a failed read keeps the rows
 *    already loaded.
 *  - Exercise isolation (XC-001): the whole view is keyed by exercise id, so filters, held rows
 *    and data all start over when the session's exercise changes.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Alert, Box, Button, IconButton, Stack, Tooltip, Typography } from '@mui/material'
import { visuallyHidden } from '@mui/utils'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faArrowRight, faArrowUp, faFlag } from '@fortawesome/free-solid-svg-icons'
import { CobraSecondaryButton } from '@/theme/styledComponents'
import { useExerciseContext } from '@/core/exerciseContext'
import { formatScenarioTime } from '@/core/clock'
import { zonedLocalToInstant } from '@/features/controller/content/zonedTime'
import { isChannelOffered } from '@/core/config/offeredFeatures'
import { cobraTheme } from '@/theme/cobraTheme'
import { useCanAddNotes } from '../hooks/useCanAddNotes'
import { useTimelineEvents } from '../hooks/useTimelineEvents'
import type { TimelineQuery, TimelineRow } from '../services/timelineService'
import { offeredWorldChannel } from '../offeredWorldChannels'
import type { WorldChannel } from '../types'
import { TimelineFilterBar, type StorylineFilter } from './timeline/TimelineFilterBar'
import {
  INITIAL_TIMELINE_FILTERS,
  TIMELINE_CHANNELS,
  type TimelineFilterState,
} from './timeline/timelineFilterState'
import { TimelineRowItem } from './timeline/TimelineRowItem'
import { actorLabel } from './timeline/actorLabel'
import { useHeldArrivals } from './timeline/useHeldArrivals'
import { NoteCapture, type NoteTarget } from './timeline/NoteCapture'

export const TIMELINE_SEARCH_DEBOUNCE_MS = 300
// The typed range shares the search delay: a date-time field changes on every keystroke.

/** The D6 features that exist only on mock data. */
export interface TimelineMockTools {
  storyline: StorylineFilter
  /** Replaced by "Add note" for an evaluator. */
  onBookmark: (anchor: string) => void
  onViewInSitu: (t: number, channel: WorldChannel) => void
  /** The mock dashboard's own annotation popover: only one of the two is ever open. */
  annotationOpen: boolean
  closeAnnotation: () => void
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

/**
 * The typed range in the exercise zone, as inclusive ISO bounds (the To minute included). A
 * reversed range is not sent: the server refuses it.
 */
function rangeBounds(from: string, to: string, timeZone: string): { from?: string; to?: string } {
  const start = from === '' ? null : zonedLocalToInstant(from, timeZone)
  const end = to === '' ? null : zonedLocalToInstant(to, timeZone)
  if (start && end && start > end) return {}
  return {
    ...(start ? { from: start.toISOString() } : {}),
    ...(end ? { to: new Date(end.getTime() + 59_999).toISOString() } : {}),
  }
}

function MockRowActions({ row, timeZone, tools, bookmarks }: {
  row: TimelineRow
  timeZone: string
  tools: TimelineMockTools
  bookmarks: boolean
}) {
  const extras = row.mock
  if (!extras) return null
  return (
    <Stack direction="row" sx={{ gap: 0.75, alignItems: 'center' }}>
      {bookmarks && <Tooltip title="Bookmark (B)">
        <IconButton
          size="small"
          aria-label={`Bookmark ${actorLabel(row)}`}
          onClick={() => tools.onBookmark(
            `${actorLabel(row)} · ${formatScenarioTime(row.scenarioTime, timeZone)}`,
          )}
          sx={{ border: '1px solid #c4c4c4', borderRadius: '6px' }}
        >
          <FontAwesomeIcon icon={faFlag} size="2xs" />
        </IconButton>
      </Tooltip>}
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

  const from = useDebounced(filters.from, TIMELINE_SEARCH_DEBOUNCE_MS)
  const to = useDebounced(filters.to, TIMELINE_SEARCH_DEBOUNCE_MS)

  const query = useMemo<TimelineQuery>(() => {
    // With a channel switched out of the staff UI, "All" must not let its rows through.
    const offered = TIMELINE_CHANNELS.filter(isChannelOffered)
    const all = offered.length === TIMELINE_CHANNELS.length ? [] : offered
    return {
      channel: filters.channel.length > 0 ? filters.channel : all,
      origin: filters.origin,
      includeNoise: filters.includeNoise,
      ...rangeBounds(from, to, timeZone),
      ...(search !== '' ? { q: search } : {}),
    }
  }, [filters.channel, filters.origin, filters.includeNoise, from, to, search, timeZone])

  const listRef = useRef<HTMLDivElement>(null)
  const [scrolled, setScrolled] = useState(false)
  const [focused, setFocused] = useState(false)
  const [newButtonFocused, setNewButtonFocused] = useState(false)
  const canNote = useCanAddNotes()
  const [capture, setCapture] = useState<{ key: number; target: NoteTarget } | null>(null)
  const openerRef = useRef<HTMLElement | null>(null)
  const noteFieldRef = useRef<HTMLTextAreaElement>(null)
  const [savedNotice, setSavedNotice] = useState(0)
  // A noted row stays put while its popover has focus.
  const holding = scrolled || focused || capture?.target.anchorKind === 'post'

  // The mock popover opened: this one gives way.
  if (capture && mockTools?.annotationOpen) setCapture(null)
  const closeAnnotation = mockTools?.closeAnnotation

  const openCapture = useCallback((target: NoteTarget, opener: HTMLElement) => {
    setSavedNotice(0)
    // Typed text is never thrown away: go back to it instead of starting another note.
    const field = noteFieldRef.current
    if (field && field.value !== '') {
      field.focus()
      return
    }
    // Only now: a kept draft still returns focus to the control that opened it.
    openerRef.current = opener
    closeAnnotation?.()
    setCapture(open => ({ key: (open?.key ?? 0) + 1, target }))
  }, [closeAnnotation])

  const addPostNote = useCallback((row: TimelineRow, opener: HTMLElement) => {
    const handle = row.personaHandle ? `@${row.personaHandle}` : null
    // A takedown row's time is the removal, not the post's, which the saved note shows.
    const label = row.kind === 'takedown'
      ? `${handle ?? actorLabel(row)}'s post (taken down)`
      : `${actorLabel(row)}${handle ? ` ${handle}` : ''} · ${
        formatScenarioTime(row.scenarioTime, timeZone)}`
    openCapture({
      anchorKind: 'post',
      anchorPostId: row.target.id,
      label,
    }, opener)
  }, [openCapture, timeZone])

  const {
    feed, isLoading, isError, retry, loadEarlier, trim, noteSaved, noteIds, rereadNotes,
    isLoadingEarlier, isEarlierError,
  } = useTimelineEvents(query, holding)
  const {
    visible, pending, jumped, nextBefore, release, announcement,
  } = useHeldArrivals(feed, JSON.stringify(query), holding)

  // A focused control that leaves the DOM (Retry after a good read, "Load earlier" after the last
  // page) would drop focus to <body>, with no reliable blur event. Hand it to the list instead.
  const lastFocused = useRef<Element | null>(null)
  useLayoutEffect(() => {
    const last = lastFocused.current
    if (!last || last.isConnected) return
    lastFocused.current = null
    if (document.activeElement === document.body) {
      listRef.current?.focus({ preventScroll: true })
    }
  })

  const storyline = mockTools?.storyline.value
  // The server leaves notes out for everyone else; so does this view.
  const permitted = canNote ? visible : visible.filter(row => row.kind !== 'note')
  const rows = storyline === undefined || storyline === 'All'
    ? permitted
    : permitted.filter(row => row.mock?.storyline === storyline)

  const isFiltered = filters.channel.length > 0 || filters.origin.length > 0
    || query.from !== undefined || query.to !== undefined || query.q !== undefined
    || (storyline !== undefined && storyline !== 'All')

  // What the view leaves out without the user having chosen a filter.
  const hidden = [
    ...(query.includeNoise ? [] : ['noise hidden']),
    ...(TIMELINE_CHANNELS.every(isChannelOffered) ? [] : ['some channels not offered']),
  ].join(', ')
  const hiddenNote = hidden === '' ? '' : ` (${hidden})`
  const emptyText = isFiltered
    ? `No events match these filters${hiddenNote}.`
    : hidden === '' ? 'No events in this exercise yet.' : `No events to show yet${hiddenNote}.`

  const toTop = () => {
    if (listRef.current) listRef.current.scrollTop = 0
    setScrolled(false)
  }

  const showNew = () => {
    release()
    trim()
    toTop()
    // The button is about to disappear: hand focus to the list, never to <body>.
    // (If nothing is waiting any more it is still here only because it has focus.)
    listRef.current?.focus({ preventScroll: true })
  }

  const changeFilters = (next: TimelineFilterState) => {
    setFilters(next)
    toTop()
  }

  const closeCapture = () => {
    // A late save must not pull focus from somewhere the user has since moved to.
    const popover = noteFieldRef.current?.closest('[role="dialog"]')
    const active = document.activeElement
    if (active === null || active === document.body || popover?.contains(active)) {
      const opener = openerRef.current
      if (opener?.isConnected) opener.focus()
      else listRef.current?.focus({ preventScroll: true })
    }
    setCapture(null)
  }

  return (
    <Stack
      sx={{ gap: 1.5 }}
      onFocus={e => { lastFocused.current = e.target }}
      onBlur={e => {
        // Forget a control the user left; one being removed is still needed above.
        const left = e.target
        queueMicrotask(() => {
          if (left.isConnected && document.activeElement !== left
            && lastFocused.current === left) lastFocused.current = null
        })
      }}
    >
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

      {canNote && (
        <Stack direction="row" sx={{ justifyContent: 'flex-end' }}>
          <CobraSecondaryButton
            size="small"
            startIcon={<FontAwesomeIcon icon={faFlag} />}
            onClick={e => openCapture(
              { anchorKind: 'moment', label: 'this moment (now)' },
              e.currentTarget,
            )}
          >
            Add moment note
          </CobraSecondaryButton>
        </Stack>
      )}
      <Box role="status" data-testid="note-announcer" sx={visuallyHidden}>
        {savedNotice > 0 && <span key={savedNotice}>Note saved</span>}
      </Box>
      {canNote && capture && (
        <NoteCapture
          key={capture.key}
          target={capture.target}
          fieldRef={noteFieldRef}
          onCancel={closeCapture}
          onSaved={id => {
            closeCapture()
            setSavedNotice(capture.key)
            void noteSaved(id)
          }}
          onSaveStart={noteIds}
          onUnconfirmed={before => void rereadNotes(before)}
        />
      )}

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

      {/* One focus boundary for "N new" and the list: moving between them keeps holding. */}
      <Stack
        sx={{ gap: 1.5 }}
        onFocus={() => setFocused(true)}
        onBlur={e => {
          // Switching window leaves the element focused: keep holding.
          const region = e.currentTarget
          if (region.contains(e.relatedTarget) || region.contains(document.activeElement)) return
          setFocused(false)
        }}
      >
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
          {(pending > 0 || jumped || newButtonFocused) && (
            <CobraSecondaryButton
              size="small"
              onClick={showNew}
              onFocus={() => setNewButtonFocused(true)}
              onBlur={e => {
                // Switching window leaves the element focused.
                if (document.activeElement !== e.currentTarget) setNewButtonFocused(false)
              }}
              startIcon={<FontAwesomeIcon icon={faArrowUp} />}
            >
              {jumped
                ? 'Timeline jumped ahead — show newest'
                : pending > 0 ? `${pending} new` : 'Up to date'}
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
              {emptyText}
            </Typography>
          )}
          <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
            {rows.map(row => (
              <TimelineRowItem
                key={row.id}
                row={row}
                timeZone={timeZone}
                onAddNote={canNote ? addPostNote : undefined}
                actions={mockTools && row.kind !== 'note' && (
                  <MockRowActions
                    row={row}
                    timeZone={timeZone}
                    tools={mockTools}
                    bookmarks={!canNote}
                  />
                )}
              />
            ))}
          </Box>
          {nextBefore && (
            <Stack sx={{ alignItems: 'center', gap: 0.75, p: 1.25 }}>
              {isEarlierError && (
                <Typography role="alert" sx={{ fontSize: 12, color: '#b3261e' }}>
                  Could not load earlier events. Try again.
                </Typography>
              )}
              {jumped && (
                <Typography id="timeline-earlier-blocked" sx={{ fontSize: 12 }}>
                  Show the newest events before loading earlier ones.
                </Typography>
              )}
              {/* aria-disabled, not disabled: a disabled button would drop focus. */}
              <CobraSecondaryButton
                size="small"
                aria-disabled={isLoadingEarlier || jumped}
                aria-describedby={jumped ? 'timeline-earlier-blocked' : undefined}
                onClick={() => {
                  if (!jumped) void loadEarlier()
                }}
              >
                {isLoadingEarlier ? 'Loading…' : 'Load earlier'}
              </CobraSecondaryButton>
            </Stack>
          )}
        </Box>
      </Stack>
    </Stack>
  )
}

export function TimelineExplorer({ mockTools }: TimelineExplorerProps) {
  const { exerciseId } = useExerciseContext()
  return <TimelineView key={exerciseId} mockTools={mockTools} />
}
