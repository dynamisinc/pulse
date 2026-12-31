/**
 * features/controller/liveWorld/LiveWorldColumn.tsx
 * ---------------------------------------------------------------------------
 * The console's LIVE WORLD column (demo-polish C2,
 * docs/features/demo-polish/18-live-world-column.md; CTL-030, CTL-031 lite,
 * CTL-001, NFR-001, NFR-002 / SOC-071, COR-001, COR-053; demo beat 2). STAFF
 * world (COBRA) showing PARTICIPANT CONTENT: the controller watches what
 * participants see, and reacts to it, without opening a second participant tab.
 *
 * ## It must never be confusable with a participant view
 * A navy title bar reading "LIVE WORLD" with a visible transport status
 * ("REALTIME" / "POLLING" / "CONNECTING" as text), a bordered panel on the
 * console surface, MONOSPACED metadata, tight hairline rows, COBRA controls — and
 * no `PostCard`, no participant skin, no avatar photos. `liveWorldTwoWorlds.test`
 * asserts the module graph imports no participant post component and no
 * `social.module.css`. See `liveWorldStyles.ts` for the tokens and `LiveWorldRow`
 * for the row anatomy.
 *
 * ## Data (see `useLiveWorldFeed`)
 * The baseline is `resolveFeed('all', { includeReplies: true })` (replies
 * included); new posts arrive on the SHARED realtime transport
 * (`defaultArrivalSource` — one connection, polling fallback). A staff session
 * reads the same participant-safe payload a participant does, so no provenance is
 * ever on screen and no `exerciseId` is ever sent (COR-001). A failed read is an
 * inline error with Retry — never an empty "all quiet". The panel is keyed by the
 * session's exercise, so switching exercise mounts a fresh column with nothing of
 * the old one left in it.
 *
 * ## Real time without disorientation (burst legibility)
 * Arrivals are batched. While the controller is READING — the list is scrolled
 * down, or keyboard focus is ANYWHERE inside it (a focused row, even the first,
 * would be pushed down and off screen by every insert above it) — arrivals are
 * held behind a visible, keyboard-reachable "N new" control instead of shifting
 * the list; at the top, with focus outside the list, they insert in place.
 * Activating "N new" (or scrolling back to the top / leaving the list) merges them
 * and returns to the top; a KEYBOARD activation also lands focus on the newest row,
 * while a mouse click leaves the list live. The list is bounded
 * (see `liveWorldModel`), rows are memoized, and the log region is
 * `role="log"` with `aria-live="off"`: a dense staff surface gets a button, not a
 * chatty live region. Only a CHANGE of filter (and the first load) is announced,
 * politely, as a count of matching rows.
 *
 * ## Every post is shown
 * A controller must see everything participants can. A post whose author is not in
 * the persona directory is listed as "UNKNOWN AUTHOR · <short id>" (never skipped),
 * and a new unknown author triggers a persona-directory refresh, throttled to once
 * per `UNKNOWN_AUTHOR_REFRESH_MS`. If the directory itself fails to load, an inline
 * alert with Retry says so and every author reads as unknown until it recovers.
 *
 * ## Filters
 * One picker: All posts (default), a hashtag chosen from the tags seen, or a
 * persona chosen from `usePersonas()`. The choice is component state (it
 * survives re-renders and arrivals), shows an active-filter chip with a clear
 * control, and the matching-row count is announced politely. "N new" counts only
 * arrivals that match the active filter, so the control never promises rows the
 * filter then hides.
 *
 * ## Row actions and the keyboard
 * Each row has **Reply as…** (`onReplyAs(ReplyTarget)`, excerpt <= 140) and the
 * optional `renderRowActions(post)` slot — C5 mounts **Take down** through it
 * (absent, not disabled, for non-controllers; that decision is C5's). Keyboard:
 * Tab reaches the list (one roving stop) and every row's controls; with focus in
 * the list `J` moves to the next (older) row, `K` to the previous (newer), `R`
 * runs Reply as… for the focused row, and `N` activates "N new" (the control sits
 * before the rows in tab order, so without `N` a keyboard user inside the list would
 * have to Shift+Tab back through every row's controls to reach it; focus never
 * leaves the list for it, and the control is never merged away while it has focus).
 * Keys typed in a popover opened from a row
 * action are ignored (a React portal's events bubble through the React tree, so
 * the handler checks the target is really inside the list's DOM).
 *
 * ## Props (implementation.md §1.11)
 * `onReplyAs(target: ReplyTarget)` — the orchestrator maps it to
 * `ctx.openComposer({ replyTo })`. `renderRowActions?(post: LiveWorldPost)`.
 * `isRowRemoved?(post)` (optional, added for C5's removed-posts store) marks a
 * row REMOVED and disables Reply as… on it. `source?` is a test seam (an
 * injectable arrival source); the console never passes it. Rows are memoized and
 * a new function identity re-renders them: wrap `renderRowActions` in
 * `useCallback` for the best performance, and give `isRowRemoved` a new identity
 * whenever the removed set changes.
 *
 * ## Pin for everyone and unread (story 08, DF-7)
 * Each row carries **Pin for everyone** / **Unpin** (`PinForAllAction`, beside *Take
 * down*) and a "Pinned for everyone" marker when pinned. A pin updates the row from this
 * console's own response at once, and from `PostPinChanged` for changes made in other
 * consoles through `pinChangeSource` (default: story 07's
 * `realtimeFeed.subscribePinChanged`, see `pinChangeSource.ts`; a test seam prop).
 * Posts that arrive live are UNREAD (bold, accent bar, "New") until half the row has been
 * visible for a second or the controller clicks **Mark all read**; the title bar shows
 * "N unread" (listed rows). Read state is per browser and per exercise in
 * `localStorage` (`useLiveWorldUnread`); the exercise id scopes that local key only and
 * is never sent anywhere. "N new" is unchanged: merged rows arrive unread.
 *
 * Time on the column is scenario time in the exercise zone (COR-053); the zone is
 * named in the toolbar. No wall-clock is shown.
 */

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { Box, Stack, Typography } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faArrowsRotate,
  faArrowUp,
  faBolt,
  faCheckDouble,
  faEllipsis,
  faTowerBroadcast,
  faTriangleExclamation,
  faXmark,
} from '@fortawesome/free-solid-svg-icons'
import type { IconDefinition } from '@fortawesome/fontawesome-svg-core'
import { useExerciseContext } from '@/core/exerciseContext'
import type { StaffPersona } from '@/features/personas'
import { invalidatePersonas, useStaffPersonas } from '@/features/personas/personaService'
import type { ReplyTarget } from '@/features/social'
import type {
  FeedStreamSource,
  FeedTransportMode,
} from '@/features/social/services/feedStreamSource'
import { CobraPrimaryButton, CobraSecondaryButton, CobraTextField } from '@/theme/styledComponents'
import { LiveWorldRow } from './LiveWorldRow'
import {
  ALL_POSTS_FILTER,
  collectTags,
  decodeFilter,
  encodeFilter,
  matchesFilter,
  MAX_PENDING,
  toLiveWorldPost,
  toReplyTarget,
  type LiveWorldEntry,
  type LiveWorldFilter,
  type LiveWorldPost,
} from './liveWorldModel'
import { liveWorldTokens, monoMeta, srOnly } from './liveWorldStyles'
import { useLiveWorldFeed } from './useLiveWorldFeed'
import { defaultPinChangeSource, type PinChangeSource } from './pinChangeSource'
import { useLiveWorldUnread, useMarkReadWhenSeen } from './useLiveWorldUnread'
import { usePublishPaneBadge } from '../console/paneBadges'
import { useCanControl } from '../access'
import { COARSE_TARGET_SX } from '../consoleTouch'
import { navyFocusScope } from '@/theme/focusRing'

/** A scroll offset (px) at or below which the list counts as "at the top". */
const TOP_THRESHOLD_PX = 4

export interface LiveWorldColumnProps {
  /** Called with the target when a controller chooses Reply as… on a row. */
  onReplyAs(target: ReplyTarget): void
  /** Optional per-row action slot (C5's Take down). Absent = nothing rendered. */
  renderRowActions?(post: LiveWorldPost): ReactNode
  /**
   * Whether a post has been taken down (C5's removed-posts store). A removed row
   * stays listed for the record with a REMOVED marker (icon + text), "Reply as…"
   * disabled and described, and `R` a no-op on it. Rows are memoized on their
   * props and call this during render, so when the answer can change, pass a
   * function with a NEW identity when it does (e.g. `useCallback` over the set a
   * store hook returns). Absent = nothing is ever marked removed.
   */
  isRowRemoved?(post: LiveWorldPost): boolean
  /** TEST SEAM: an injectable arrival source (defaults to the shared transport). */
  source?: FeedStreamSource
  /**
   * TEST SEAM: where pin changes made in OTHER consoles come from (defaults to story 07's
   * `realtimeFeed.subscribePinChanged`). Must be a stable reference.
   */
  pinChangeSource?: PinChangeSource
}

interface TransportDisplay {
  readonly label: string
  readonly icon: IconDefinition
  readonly hint: string
}

const TRANSPORT_DISPLAY: Readonly<Record<FeedTransportMode, TransportDisplay>> = {
  realtime: {
    label: 'REALTIME',
    icon: faBolt,
    hint: 'New posts arrive over the live connection.',
  },
  polling: {
    label: 'POLLING',
    icon: faArrowsRotate,
    hint: 'The live connection is unavailable; checking for new posts every few seconds.',
  },
  connecting: {
    label: 'CONNECTING',
    icon: faEllipsis,
    hint: 'Connecting to the live feed.',
  },
}

/** A row resolved against the persona directory (`persona` is undefined for an unknown author). */
interface ResolvedRow {
  readonly entry: LiveWorldEntry
  readonly persona: StaffPersona | undefined
}

/**
 * The least time between two persona-directory refreshes triggered by an unknown
 * author. An unknown author usually means the directory is a step behind the feed;
 * one refresh normally fixes it, and an author who stays unknown (a removed
 * persona) must not turn the column into a polling loop.
 */
export const UNKNOWN_AUTHOR_REFRESH_MS = 30_000

/**
 * Gap (ms) between clearing the polite region and writing the new text into it.
 * A live region only speaks a CHANGE, so an identical string (the same filter,
 * the same count) needs an empty render in between to be announced again.
 */
const ANNOUNCE_DELAY_MS = 50

const ROW_SELECTOR = '[data-live-world-row]'

/** True when `target` is somewhere keys should type text (never steal `j`/`k`/`r`). */
function isTextEntry(target: HTMLElement): boolean {
  return target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]')
    !== null
}

/** The Live world column: the exercise's posts as dense staff rows. See the module header. */
export function LiveWorldColumn(props: LiveWorldColumnProps) {
  // `exerciseId` is read ONLY as a React key (never sent anywhere): a switch of
  // the session's exercise remounts the panel, dropping every row, the buffer and
  // the filter of the old exercise (COR-001). It also scopes the LOCAL unread store
  // (a localStorage key, story 08): read state is per exercise, and nothing is sent.
  const { exerciseId, timeZone } = useExerciseContext()
  return (
    <LiveWorldPanel
      key={exerciseId}
      readStateScope={exerciseId}
      timeZone={timeZone}
      {...props}
    />
  )
}

interface LiveWorldPanelProps extends LiveWorldColumnProps {
  readonly timeZone: string
  /** Scopes the per-browser unread store (story 08). Local only. */
  readonly readStateScope: string
}

function LiveWorldPanel({
  timeZone,
  readStateScope,
  onReplyAs,
  renderRowActions,
  isRowRemoved,
  source,
  pinChangeSource = defaultPinChangeSource,
}: LiveWorldPanelProps) {
  const canControl = useCanControl()
  // Archived personas are read too: their posts stay in the feed and keep their author (#1117).
  // The persona filter still offers only the active ones.
  const {
    personas,
    loading: personasLoading,
    error: personasError,
  } = useStaffPersonas(true)
  const personaById = useMemo(
    () => new Map<string, StaffPersona>(personas.map(persona => [persona.id, persona])),
    [personas],
  )

  const [filter, setFilter] = useState<LiveWorldFilter>(ALL_POSTS_FILTER)
  const [activeId, setActiveId] = useState<string | null>(null)
  // A fresh object per "N new" activation, so each one runs the effect below.
  const [topRequest, setTopRequest] = useState<{ readonly focusTop: boolean } | null>(null)
  const [announcement, setAnnouncement] = useState('')
  const filterId = useId()

  const listRef = useRef<HTMLDivElement>(null)
  const filterInputRef = useRef<HTMLSelectElement>(null)
  const newButtonRef = useRef<HTMLButtonElement>(null)
  // "Reading" = the controller is not just watching the top of the list: it is
  // scrolled down, OR keyboard focus is anywhere inside it (a focused row — even
  // row 0 — would be pushed down and off screen by every insert above it). Refs,
  // not state: they are read at arrival time and must not re-render the list.
  const scrolledRef = useRef(false)
  const focusInListRef = useRef(false)
  const isReading = useCallback(() => scrolledRef.current || focusInListRef.current, [])

  const feed = useLiveWorldFeed({ isReading, ...(source !== undefined ? { source } : {}) })
  const { showPending, setPinned } = feed

  // Pin changes made in OTHER consoles (`PostPinChanged`). This console's own changes
  // apply from the pin call's response (`setPinned` through the row's action).
  useEffect(
    () => pinChangeSource.subscribePinChanged(event => setPinned(event.postId, event.pinnedForAll)),
    [pinChangeSource, setPinned],
  )

  // Unread (story 08): derived per post, remembered per browser and exercise.
  const unread = useLiveWorldUnread({
    scope: readStateScope,
    rows: feed.rows,
    pending: feed.pending,
    ready: feed.status === 'ready',
  })
  const { unreadIds, unreadCount, markRead, markAllRead } = unread
  // Tablet pane-switcher badge "N new" (mobile-tablet story 12): every unread post, listed or held.
  usePublishPaneBadge('liveWorld', unreadIds.size)

  // The latest `onReplyAs`, behind a stable callback, so rows (memoized) never
  // re-render just because the parent passed a fresh function.
  const onReplyAsRef = useRef(onReplyAs)
  useLayoutEffect(() => {
    onReplyAsRef.current = onReplyAs
  })
  const handleReply = useCallback((post: LiveWorldPost) => {
    onReplyAsRef.current(toReplyTarget(post))
  }, [])
  const isRowRemovedRef = useRef(isRowRemoved)
  useLayoutEffect(() => {
    isRowRemovedRef.current = isRowRemoved
  })

  // --- derived collections ---------------------------------------------------
  const visible = useMemo<readonly ResolvedRow[]>(() => {
    const rows: ResolvedRow[] = []
    for (const entry of feed.rows) {
      // A controller must see EVERY post: an author the directory doesn't know
      // is listed as UNKNOWN AUTHOR (persona undefined), never skipped.
      if (matchesFilter(entry, filter)) {
        rows.push({ entry, persona: personaById.get(entry.view.authorPersonaId) })
      }
    }
    return rows
  }, [feed.rows, personaById, filter])

  // Unread rows become read once half of the row has been visible for a second.
  useMarkReadWhenSeen(listRef, markRead, visible, unreadIds)

  const pendingCount = useMemo(
    () => feed.pending.filter(entry => matchesFilter(entry, filter)).length,
    [feed.pending, filter],
  )

  const tagOptions = useMemo(() => {
    const tags = collectTags([...feed.rows, ...feed.pending])
    // Keep an active tag selectable even after its posts have scrolled out, and
    // keep the options alphabetical so they never reshuffle while choosing.
    return filter.kind === 'hashtag' && !tags.includes(filter.tag)
      ? [...tags, filter.tag].sort((a, b) => a.localeCompare(b))
      : tags
  }, [feed.rows, feed.pending, filter])

  const personaOptions = useMemo(
    () => personas.filter(persona => persona.archived !== true).sort((a, b) => a.displayName.localeCompare(b.displayName)),
    [personas],
  )

  // Load / failure state (also drives the unknown-author refresh below).
  const feedFailed = feed.status === 'error'
  const personasFailed = !feedFailed && personasError !== undefined && personas.length === 0
  const loading = !feedFailed && (feed.status === 'loading' || personasLoading)

  const hasRows = visible.length > 0
  const effectiveActiveId = visible.some(row => row.entry.view.id === activeId)
    ? activeId
    : visible[0]?.entry.view.id ?? null

  // --- announcements (polite, on filter change + first load only) ------------
  const visibleCountRef = useRef(0)
  useLayoutEffect(() => {
    visibleCountRef.current = visible.length
  })
  const filterKey = encodeFilter(filter)
  const loaded = feed.status === 'ready' && !personasLoading
  useEffect(() => {
    if (!loaded) return undefined
    const count = visibleCountRef.current
    const noun = count === 1 ? 'post' : 'posts'
    let text: string
    if (filter.kind === 'hashtag') {
      text = `${count} ${noun} ${count === 1 ? 'matches' : 'match'} #${filter.tag}`
    } else if (filter.kind === 'persona') {
      const handle = personaById.get(filter.personaId)?.handle
      text = `${count} ${noun} by ${handle !== undefined ? `@${handle}` : 'this persona'}`
    } else {
      text = `${count} ${noun} shown`
    }
    // Clear first, write after a beat: an identical string is only announced again
    // if the region visibly changed in between.
    setAnnouncement('')
    const timer = setTimeout(() => setAnnouncement(text), ANNOUNCE_DELAY_MS)
    return () => clearTimeout(timer)
    // Deliberately keyed on the filter and load state only: arrivals must NOT
    // re-announce (the log stays aria-live="off").
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterKey, loaded])

  // A post by an author the directory doesn't know usually means the directory is
  // a step behind the feed: refresh it, throttled to once per
  // UNKNOWN_AUTHOR_REFRESH_MS. Keyed on the SET of unknown author ids, so a NEW
  // unknown author triggers (a trailing call when throttled) while one that stays
  // unknown (a removed persona) is not retried in a loop. `performance.now()` is a
  // monotonic interval clock, not a wall-clock read.
  const unknownAuthorKey = useMemo(() => {
    if (personasLoading || personasFailed) return ''
    const unknown = new Set<string>()
    for (const entry of feed.rows) {
      if (!personaById.has(entry.view.authorPersonaId)) unknown.add(entry.view.authorPersonaId)
    }
    for (const entry of feed.pending) {
      if (!personaById.has(entry.view.authorPersonaId)) unknown.add(entry.view.authorPersonaId)
    }
    return [...unknown].sort().join('|')
  }, [feed.rows, feed.pending, personaById, personasLoading, personasFailed])
  const lastRefreshRef = useRef<number | null>(null)
  useEffect(() => {
    if (unknownAuthorKey === '') return undefined
    const refresh = () => {
      lastRefreshRef.current = performance.now()
      invalidatePersonas()
    }
    const sinceLast = lastRefreshRef.current === null
      ? Infinity
      : performance.now() - lastRefreshRef.current
    const wait = UNKNOWN_AUTHOR_REFRESH_MS - sinceLast
    if (wait <= 0) {
      refresh()
      return undefined
    }
    const timer = setTimeout(refresh, wait)
    return () => clearTimeout(timer)
  }, [unknownAuthorKey])

  // The list unmounts when nothing is visible; a fresh list starts "at the top".
  useEffect(() => {
    if (!hasRows) {
      scrolledRef.current = false
      focusInListRef.current = false
    }
  }, [hasRows])

  // A focused row that is removed (evicted from the bounded list, or filtered
  // out) does not reliably fire `blur`: without this, "reading by focus" could
  // stay latched and hold every future arrival behind "N new" forever.
  useLayoutEffect(() => {
    const list = listRef.current
    if (list === null || !list.contains(document.activeElement)) {
      focusInListRef.current = false
    }
  }, [visible])

  // "N new" → return to the top, and (keyboard) put focus on the newest row.
  useLayoutEffect(() => {
    if (topRequest === null) return
    const list = listRef.current
    if (list === null) return
    list.scrollTop = 0
    scrolledRef.current = false
    if (topRequest.focusTop) list.querySelector<HTMLElement>(ROW_SELECTOR)?.focus()
  }, [topRequest])

  // `focusTop`: land focus on the newest row. Keyboard activations need it (the
  // control unmounts and focus would be lost) — but focus inside the list means
  // "reading", which holds the NEXT arrivals again, so a mouse click (which has no
  // focus to preserve) leaves the list live instead.
  const showNew = useCallback((focusTop: boolean) => {
    showPending()
    setTopRequest({ focusTop })
  }, [showPending])

  // --- list event handlers ----------------------------------------------------
  const handleScroll = useCallback(() => {
    const list = listRef.current
    if (list === null) return
    scrolledRef.current = list.scrollTop > TOP_THRESHOLD_PX
    // Back at the top and not reading by focus: the held arrivals may land. Not
    // while the "N new" control itself has focus — it would vanish under the user.
    if (
      !scrolledRef.current &&
      !focusInListRef.current &&
      document.activeElement !== newButtonRef.current
    ) {
      showPending()
    }
  }, [showPending])

  const handleFocus = useCallback((event: FocusEvent<HTMLDivElement>) => {
    const list = listRef.current
    const target = event.target
    if (list === null || !(target instanceof HTMLElement)) return
    const row = target.closest<HTMLElement>(ROW_SELECTOR)
    if (row === null || !list.contains(row)) return
    setActiveId(row.dataset.postId ?? null)
    // ANY focus inside the list counts as reading — row 0 included: it would
    // otherwise be pushed down and out of view by every insert above it.
    focusInListRef.current = true
  }, [])

  const handleBlur = useCallback((event: FocusEvent<HTMLDivElement>) => {
    const next = event.relatedTarget
    if (next instanceof Node && listRef.current?.contains(next)) return
    focusInListRef.current = false
    // Moving to the "N new" control must not merge (and so remove) it: the
    // controller is on their way to activate it.
    if (!scrolledRef.current && next !== newButtonRef.current) showPending()
  }, [showPending])

  const handleKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.repeat) return
    if (event.altKey || event.ctrlKey || event.metaKey) return
    const list = listRef.current
    const target = event.target
    // `contains` (DOM) — not the React tree — so a popover portalled out of a
    // row action never triggers J/K/R.
    if (list === null || !(target instanceof HTMLElement) || !list.contains(target)) return
    if (isTextEntry(target)) return
    const row = target.closest<HTMLElement>(ROW_SELECTOR)
    if (row === null) return

    const key = event.key.toLowerCase()
    if (key === 'j' || key === 'k') {
      const rows = Array.from(list.querySelectorAll<HTMLElement>(ROW_SELECTOR))
      const next = rows[rows.indexOf(row) + (key === 'j' ? 1 : -1)]
      event.preventDefault()
      next?.focus()
    } else if (key === 'r' && canControl) {
      const found = visible.find(item => item.entry.view.id === row.dataset.postId)
      if (found === undefined) return
      const post = toLiveWorldPost(found.entry.view, found.persona, found.entry.pinnedForAll)
      // A removed post can't be replied to: the shortcut is a no-op on its row.
      if (isRowRemovedRef.current?.(post) === true) return
      event.preventDefault()
      handleReply(post)
    } else if (key === 'n' && pendingCount > 0) {
      // The "N new" control, from the list: it precedes the rows in tab order, so
      // Shift+Tab would otherwise walk back through every row's controls to reach it.
      event.preventDefault()
      showNew(true)
    }
  }, [visible, handleReply, pendingCount, showNew, canControl])

  const clearFilter = useCallback(() => {
    setFilter(ALL_POSTS_FILTER)
    filterInputRef.current?.focus()
  }, [])

  // --- render ------------------------------------------------------------------
  const transport = TRANSPORT_DISPLAY[feed.mode]
  const filtered = filter.kind !== 'all'
  const filterLabel = filter.kind === 'hashtag'
    ? `#${filter.tag}`
    : filter.kind === 'persona'
      ? `@${personaById.get(filter.personaId)?.handle ?? 'unknown'}`
      : ''
  const countLabel = `${visible.length}${filtered ? ` of ${feed.rows.length}` : ''} ${
    visible.length === 1 && !filtered ? 'post' : 'posts'
  }`

  return (
    <Box
      data-testid="live-world-column"
      sx={{
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        display: 'flex',
        flexDirection: 'column',
        bgcolor: liveWorldTokens.surface,
        border: `1px solid ${liveWorldTokens.panelBorder}`,
        borderRadius: '4px',
        overflow: 'hidden',
      }}
    >
      {/* Title bar: unmistakably the machine, never the fiction. */}
      <Stack
        component="header"
        direction="row"
        sx={{
          flex: 'none',
          alignItems: 'center',
          flexWrap: 'wrap',
          rowGap: 0.5,
          columnGap: 1.5,
          px: '10px',
          py: '6px',
          bgcolor: liveWorldTokens.barBackground,
          borderBottom: `1px solid ${liveWorldTokens.barBorder}`,
          color: liveWorldTokens.barText,
          // Navy bar: the staff focus ring goes white here (#932).
          ...navyFocusScope,
        }}
      >
        <FontAwesomeIcon icon={faTowerBroadcast} aria-hidden="true" />
        <Typography
          component="h2"
          sx={{ fontSize: 12, fontWeight: 800, letterSpacing: '0.12em' }}
        >
          LIVE WORLD
        </Typography>
        <Box
          role="status"
          data-testid="live-world-transport"
          data-mode={feed.mode}
          title={transport.hint}
          sx={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '5px',
            px: '7px',
            py: '1px',
            border: `1px solid ${liveWorldTokens.barTextMuted}`,
            borderRadius: '3px',
            fontFamily: liveWorldTokens.mono,
            fontSize: 11,
            fontWeight: 700,
            letterSpacing: '0.08em',
          }}
        >
          <FontAwesomeIcon icon={transport.icon} aria-hidden="true" />
          {transport.label}
          <Box component="span" sx={srOnly}>{`. ${transport.hint}`}</Box>
        </Box>
        <Box sx={{ flex: 1 }} />
        <Box
          data-testid="live-world-count"
          sx={{
            fontFamily: liveWorldTokens.mono,
            fontSize: 11,
            color: liveWorldTokens.barTextMuted,
          }}
        >
          {countLabel}
        </Box>
        <Box
          data-testid="live-world-unread-count"
          sx={{
            fontFamily: liveWorldTokens.mono,
            fontSize: 11,
            fontWeight: 700,
            color: liveWorldTokens.barText,
          }}
        >
          {`${unreadCount} unread`}
        </Box>
      </Stack>

      {/* Toolbar: filter, active-filter chip, scenario-time zone, key hints. */}
      <Stack
        direction="row"
        sx={{
          flex: 'none',
          alignItems: 'center',
          gap: 1.5,
          flexWrap: 'wrap',
          px: '10px',
          // 10px on top: the select's floating "Filter" label sits above its box.
          pt: '10px',
          pb: '6px',
          bgcolor: liveWorldTokens.toolbar,
          borderBottom: `1px solid ${liveWorldTokens.hairline}`,
        }}
      >
        <CobraTextField
          select
          size="small"
          id={filterId}
          label="Filter"
          value={filterKey}
          onChange={event => setFilter(decodeFilter(event.target.value))}
          inputRef={filterInputRef}
          slotProps={{
            select: { native: true },
            htmlInput: { 'data-testid': 'live-world-filter' },
          }}
          sx={{ flex: '0 1 240px', minWidth: 190, '& .MuiInputBase-root': { fontSize: 12 } }}
        >
          <option value="all">All posts</option>
          {tagOptions.length > 0 && (
            <optgroup label="Hashtag">
              {tagOptions.map(tag => (
                <option key={tag} value={encodeFilter({ kind: 'hashtag', tag })}>
                  {`#${tag}`}
                </option>
              ))}
            </optgroup>
          )}
          {personaOptions.length > 0 && (
            <optgroup label="Persona">
              {personaOptions.map(persona => (
                <option
                  key={persona.id}
                  value={encodeFilter({ kind: 'persona', personaId: persona.id })}
                >
                  {`${persona.displayName} (@${persona.handle})`}
                </option>
              ))}
            </optgroup>
          )}
        </CobraTextField>

        {filtered && (
          <Box
            data-testid="live-world-filter-chip"
            sx={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              pl: '8px',
              pr: '2px',
              py: '1px',
              border: `1px solid ${liveWorldTokens.focus}`,
              borderRadius: '3px',
              bgcolor: liveWorldTokens.surface,
              fontFamily: liveWorldTokens.mono,
              fontSize: 11,
              fontWeight: 700,
              color: liveWorldTokens.focus,
            }}
          >
            <span>{`FILTER: ${filterLabel}`}</span>
            <Box
              component="button"
              type="button"
              aria-label={`Clear filter ${filterLabel}`}
              data-testid="live-world-filter-clear"
              onClick={clearFilter}
              sx={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 20,
                height: 20,
                p: 0,
                border: 0,
                borderRadius: '2px',
                bgcolor: 'transparent',
                color: 'inherit',
                cursor: 'pointer',
                '&:hover': { bgcolor: liveWorldTokens.surfaceHover },
                '&:focus-visible': {
                  outline: `2px solid ${liveWorldTokens.focus}`,
                  outlineOffset: '1px',
                },
                ...COARSE_TARGET_SX,
              }}
            >
              <FontAwesomeIcon icon={faXmark} aria-hidden="true" />
            </Box>
          </Box>
        )}

        <CobraSecondaryButton
          size="small"
          data-testid="live-world-mark-all-read"
          // `aria-disabled` + a no-op (not `disabled`): clicking it at zero, or the count
          // reaching zero under it, must not drop keyboard focus to <body> (Gate-1 L1).
          aria-disabled={unreadCount === 0}
          onClick={() => {
            if (unreadCount > 0) markAllRead()
          }}
          sx={{
            py: '1px',
            px: '10px',
            fontSize: 12,
            gap: '6px',
            '&[aria-disabled="true"]': { opacity: 0.55, cursor: 'default' },
            ...COARSE_TARGET_SX,
          }}
        >
          <FontAwesomeIcon icon={faCheckDouble} aria-hidden="true" />
          Mark all read
        </CobraSecondaryButton>

        <Box sx={{ flex: 1 }} />
        <Box sx={{ ...monoMeta, display: 'flex', alignItems: 'center', gap: '10px' }}>
          <span data-testid="live-world-zone">{`SCENARIO TIME · ${timeZone}`}</span>
          <span aria-hidden="true">
            <Box component="kbd" sx={kbdSx}>J</Box>
            <Box component="kbd" sx={kbdSx}>K</Box>
            {' move · '}
            <Box component="kbd" sx={kbdSx}>R</Box>
            {' reply · '}
            <Box component="kbd" sx={kbdSx}>N</Box>
            {' new'}
          </span>
          <Box component="span" sx={srOnly}>
            Keyboard, with focus in the list: J and K move between posts, R replies as a
            persona, N shows new posts.
          </Box>
        </Box>
      </Stack>

      {/* Errors: inline, with Retry — a failure is never "all quiet". */}
      {(feedFailed || personasFailed) && (
        <Stack
          role="alert"
          data-testid="live-world-error"
          direction="row"
          sx={{
            flex: 'none',
            alignItems: 'center',
            gap: 1,
            px: '10px',
            py: '8px',
            borderBottom: `1px solid ${liveWorldTokens.hairline}`,
            borderLeft: `4px solid ${liveWorldTokens.danger}`,
            color: liveWorldTokens.ink,
            fontSize: 12.5,
          }}
        >
          <Box component="span" sx={{ color: liveWorldTokens.danger, display: 'inline-flex' }}>
            <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden="true" />
          </Box>
          <span>
            {feedFailed
              ? 'The live world feed could not be loaded.'
              : 'The persona directory could not be loaded, so authors show as UNKNOWN.'}
          </span>
          <Box sx={{ flex: 1 }} />
          <CobraSecondaryButton
            size="small"
            data-testid="live-world-retry"
            onClick={feedFailed ? feed.retry : invalidatePersonas}
            sx={{ py: '1px', px: '12px', fontSize: 12, ...COARSE_TARGET_SX }}
          >
            Retry
          </CobraSecondaryButton>
        </Stack>
      )}

      {/* The list area. The "N new" control precedes the list in DOM order, so a
          keyboard user (Shift+Tab from a row, or Tab from the toolbar) reaches it
          without walking every row. It overlays the list, so it never moves it. */}
      <Box
        sx={{
          position: 'relative',
          flex: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        {pendingCount > 0 && (
          <Box
            sx={{
              position: 'absolute',
              top: 8,
              left: '50%',
              transform: 'translateX(-50%)',
              zIndex: 2,
            }}
          >
            <CobraPrimaryButton
              ref={newButtonRef}
              size="small"
              data-testid="live-world-new"
              aria-label={`Show ${pendingCount >= MAX_PENDING ? `${MAX_PENDING}+` : pendingCount} new ${
                pendingCount === 1 ? 'post' : 'posts'}`}
              // `detail === 0` is a keyboard-initiated click: only then is focus moved
              // into the list (see `showNew`).
              onClick={event => showNew(event.detail === 0)}
              sx={{
                py: '2px',
                px: '12px',
                fontSize: 12,
                fontWeight: 700,
                fontFamily: liveWorldTokens.mono,
                gap: '6px',
                boxShadow: '0 2px 6px rgba(0, 0, 0, 0.3)',
                // Story 14: the touch twin of the N key, 44px under a coarse pointer.
                ...COARSE_TARGET_SX,
              }}
            >
              <FontAwesomeIcon icon={faArrowUp} aria-hidden="true" />
              {`${pendingCount >= MAX_PENDING ? `${MAX_PENDING}+` : pendingCount} new`}
            </CobraPrimaryButton>
          </Box>
        )}

        {hasRows ? (
          <Box
            ref={listRef}
            role="log"
            aria-live="off"
            aria-label="Live world posts, newest first"
            aria-busy={loading}
            data-testid="live-world-list"
            onScroll={handleScroll}
            onFocus={handleFocus}
            onBlur={handleBlur}
            onKeyDown={handleKeyDown}
            sx={{
              // `relative`: the visually-hidden text in every row is absolutely
              // positioned and must be contained by (and scroll with) this list.
              position: 'relative',
              flex: 1,
              minHeight: 0,
              minWidth: 0,
              overflowY: 'auto',
              overflowX: 'hidden',
            }}
          >
            {visible.map(row => (
              <LiveWorldRow
                key={row.entry.view.id}
                entry={row.entry}
                persona={row.persona}
                timeZone={timeZone}
                active={row.entry.view.id === effectiveActiveId}
                onReply={handleReply}
                unread={unreadIds.has(row.entry.view.id)}
                onPinnedChange={setPinned}
                {...(renderRowActions !== undefined ? { renderRowActions } : {})}
                {...(isRowRemoved !== undefined ? { isRowRemoved } : {})}
              />
            ))}
          </Box>
        ) : (
          <Box
            role={loading ? 'status' : undefined}
            data-testid="live-world-empty"
            sx={{ flex: 1, p: '14px 12px', ...monoMeta, fontSize: 12 }}
          >
            {loading
              ? 'Loading the live world…'
              : feedFailed
                ? ''
                : filtered
                  ? 'No posts match this filter.'
                  : 'No posts in this exercise yet.'}
          </Box>
        )}
      </Box>

      {/* Polite count of matching rows — announced on filter change / first load. */}
      <Box
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="live-world-announcer"
        sx={srOnly}
      >
        {announcement}
      </Box>
    </Box>
  )
}

/** A keycap in the toolbar hint (mono, bordered — staff chrome, like the console's own). */
const kbdSx = {
  fontFamily: liveWorldTokens.mono,
  fontSize: 10,
  fontWeight: 700,
  color: liveWorldTokens.focus,
  border: `1px solid ${liveWorldTokens.panelBorder}`,
  borderRadius: '3px',
  bgcolor: liveWorldTokens.surface,
  px: '4px',
  mx: '1px',
} as const
