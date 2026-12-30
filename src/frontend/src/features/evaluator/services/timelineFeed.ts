/**
 * features/evaluator/services/timelineFeed.ts
 * ---------------------------------------------------------------------------
 * Pure merge rules for the live timeline (evaluation-timeline story 06): what the client HOLDS
 * after a newest-page poll or a "Load earlier" page. STAFF world, no React.
 *
 *  - `ownIds` are notes this reader just saved (evaluator-tools 02): never held back as "new"
 *    and not announced as arrivals.
 *  - Rows merge by `id`; the incoming copy wins. A held id whose kind or position changed
 *    (`samePlace`) has MOVED: it counts as an arrival.
 *  - A newly arrived `takedown` / `content_retracted` row also marks the original already held.
 *  - A newest page that shares no row, in its held place, with what is held means rows were
 *    missed: the list resets to that page rather than leaving a silent gap (`generation` bumps).
 *    A moved row is no such overlap.
 *  - Polling never grows the list past its cap: the oldest rows are dropped and the older cursor
 *    moves back to the last row kept, so "Load earlier" reads them again. Cursors are opaque, so
 *    the list is only ever cut after a row the server has issued a cursor for (the last row of a
 *    page). A cursor marks a PLACE in the order, so a row that moves (or goes) loses its
 *    stored one. The cap is `TIMELINE_MAX_ROWS`. It is not applied while the list is held for a
 *    reader; releasing the list applies it (`capFeed`).
 *  - Rows from "Load earlier" are the oldest held, so any trim would cut them first: while one is
 *    held, the cap is not applied. Past the hard ceiling (`TIMELINE_CEILING_ROWS`) they are given
 *    up and the list is cut to the cap as usual, so it stays bounded and "Load earlier" reads
 *    them again. Like the cap, the ceiling waits until a held list is released.
 *  - A newest page with no older cursor is the whole list: any held row absent from it is
 *    dropped. Otherwise a held row newer than the newest page's oldest row, but absent from
 *    that page, is one the server no longer returns: it is dropped. An EMPTY page changes
 *    nothing.
 */

import type { TimelinePage, TimelineRow } from './timelineService'

export const TIMELINE_MAX_ROWS = 1000
/** The most a list holding "Load earlier" rows may grow to. */
export const TIMELINE_CEILING_ROWS = 3 * TIMELINE_MAX_ROWS

export interface TimelineFeed {
  items: TimelineRow[]
  nextBefore: string | null
  /** Bumps on every gap reset. */
  generation: number
  /** The last batch of rows a newest-page read added; `seq` bumps per batch. */
  arrivals: { seq: number; count: number }
  /** Rows that came from "Load earlier": they are never held back as "new". */
  earlierIds: ReadonlySet<string>
  /** Ids of rows the reader saved: shown at once, never held back as "new". */
  ownIds: ReadonlySet<string>
  /** Server cursors by the id of the row each one follows. */
  cursors: ReadonlyMap<string, string>
}

/** Records the cursor a page came with against its last row. */
function withCursor(
  cursors: ReadonlyMap<string, string>,
  page: TimelinePage,
): ReadonlyMap<string, string> {
  const last = page.items[page.items.length - 1]
  if (last === undefined || page.nextBefore === null) return cursors
  return new Map(cursors).set(last.id, page.nextBefore)
}

/**
 * Drops the oldest rows past the cap, cutting after the deepest row that has a cursor. A feed
 * holding "Load earlier" rows is left whole (the reader asked for them) until it passes the hard
 * ceiling; then they are given up with the rest.
 */
export function capFeed(feed: TimelineFeed): TimelineFeed {
  const limit = feed.earlierIds.size > 0 ? TIMELINE_CEILING_ROWS : TIMELINE_MAX_ROWS
  if (feed.items.length <= limit) return feed
  for (let index = TIMELINE_MAX_ROWS - 1; index >= 0; index -= 1) {
    const last = feed.items[index]
    const cursor = last && feed.cursors.get(last.id)
    if (cursor === undefined) continue
    const items = feed.items.slice(0, index + 1)
    const kept = new Set(items.map(row => row.id))
    return {
      ...feed,
      items,
      nextBefore: cursor,
      // The cut is above every "Load earlier" row, or keeps it as an ordinary one.
      earlierIds: new Set(),
      cursors: new Map([...feed.cursors].filter(([id]) => kept.has(id))),
    }
  }
  return feed
}

/** The digits past the millisecond: the server writes and orders by 100 ns, `Date` keeps 1 ms. */
function subMillis(iso: string): number {
  return Number((/\.\d{3}(\d{1,4})/.exec(iso)?.[1] ?? '').padEnd(4, '0'))
}

/** Positive when `a` is later than `b`. Any offset. */
function compareInstants(a: string, b: string): number {
  return Date.parse(a) - Date.parse(b) || subMillis(a) - subMillis(b)
}

/**
 * Whether two copies of one id are the same kind of event at the same place in the order. Times
 * are compared as instants: the same instant written with another offset is not a move.
 */
export function samePlace(a: TimelineRow, b: TimelineRow): boolean {
  if (a.kind !== b.kind || compareInstants(a.scenarioTime, b.scenarioTime) !== 0) return false
  if (a.wallClockTime === null || b.wallClockTime === null) {
    return a.wallClockTime === b.wallClockTime
  }
  return compareInstants(a.wallClockTime, b.wallClockTime) === 0
}

/**
 * The server's order (story 05), newest first: scenario time, then wall clock with NO wall clock
 * first within a tie (takedowns, retractions and alerts must not sink under a clock freeze),
 * then id descending.
 */
export function newestFirst(a: TimelineRow, b: TimelineRow): number {
  const scenario = compareInstants(b.scenarioTime, a.scenarioTime)
  if (scenario !== 0) return scenario
  if (a.wallClockTime !== b.wallClockTime) {
    if (a.wallClockTime === null) return -1
    if (b.wallClockTime === null) return 1
    const wall = compareInstants(b.wallClockTime, a.wallClockTime)
    if (wall !== 0) return wall
  }
  // Ordinal (code unit) comparison, as the server's; never `localeCompare`.
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0
}

/** Keeps the held object when nothing changed, so a memoised row does not re-render. */
function keep(held: TimelineRow | undefined, next: TimelineRow): TimelineRow {
  return held !== undefined && JSON.stringify(held) === JSON.stringify(next) ? held : next
}

/** Applies the takedown / retraction rows among `causes` to `row`. */
function marked(row: TimelineRow, causes: readonly TimelineRow[]): TimelineRow {
  let result = row
  for (const cause of causes) {
    if (cause.target.id !== result.target.id || cause.id === result.id) continue
    if (cause.kind === 'takedown' && (result.kind === 'post' || result.kind === 'reply')) {
      if (!result.flags.takenDown) {
        result = { ...result, flags: { ...result.flags, takenDown: true } }
      }
    } else if (cause.kind === 'content_retracted' && result.kind === 'content_published') {
      if (!result.flags.retracted) {
        result = { ...result, flags: { ...result.flags, retracted: true } }
      }
    }
  }
  return result
}

/** `feed` with every note row among `rows` that is not in `before` counted as the reader's own. */
export function ownNewNotes(
  feed: TimelineFeed,
  rows: readonly TimelineRow[],
  before: ReadonlySet<string>,
): TimelineFeed {
  const added = rows.filter(row => row.kind === 'note' && !before.has(row.id))
  if (added.length === 0) return feed
  return { ...feed, ownIds: new Set([...feed.ownIds, ...added.map(row => row.id)]) }
}

/**
 * Folds a newest-page read into what is held. `trim: false` leaves the cap for later.
 * `notesBeforeSave` is given after a save with no answer: a note row not in it is the reader's own.
 */
export function mergeNewestPage(
  previous: TimelineFeed | undefined,
  page: TimelinePage,
  { trim = true, notesBeforeSave }: {
    trim?: boolean
    notesBeforeSave?: ReadonlySet<string>
  } = {},
): TimelineFeed {
  const held = previous && notesBeforeSave
    ? ownNewNotes(previous, page.items, notesBeforeSave)
    : previous
  if (held === undefined) {
    return {
      items: page.items,
      nextBefore: page.nextBefore,
      generation: 0,
      arrivals: { seq: 0, count: 0 },
      earlierIds: new Set(),
      ownIds: new Set(),
      cursors: withCursor(new Map(), page),
    }
  }

  // An empty page says nothing about the rows held: not a gap, and nothing to drop.
  if (page.items.length === 0 && held.items.length > 0) return held

  const byId = new Map(held.items.map(row => [row.id, row]))
  // New ids, and held ids that moved.
  const arrived = page.items.filter(row => {
    const before = byId.get(row.id)
    return before === undefined || !samePlace(before, row)
  })
  const announced = arrived.filter(row => !held.ownIds.has(row.id)).length
  const arrivals = announced > 0
    ? { seq: held.arrivals.seq + 1, count: announced }
    : held.arrivals

  const overlaps = arrived.length < page.items.length
  if (!overlaps && held.items.length > 0) {
    return {
      items: page.items,
      nextBefore: page.nextBefore,
      generation: held.generation + 1,
      arrivals,
      earlierIds: new Set(),
      ownIds: held.ownIds,
      cursors: withCursor(new Map(), page),
    }
  }

  // Rows in the page already carry the server's flags; only the others need marking.
  const inPage = new Set(page.items.map(row => row.id))
  for (const row of page.items) byId.set(row.id, keep(byId.get(row.id), row))
  // The page is every row down to its oldest, so a newer held row it omits is gone. With no
  // older cursor it is every row there is.
  const whole = page.nextBefore === null
  const oldest = page.items[page.items.length - 1]
  if (oldest !== undefined) {
    for (const row of held.items) {
      if (!inPage.has(row.id) && (whole || newestFirst(row, oldest) < 0)) byId.delete(row.id)
    }
  }
  const items = [...byId.values()]
    .map(row => (inPage.has(row.id) ? row : marked(row, arrived)))
    .sort(newestFirst)

  // A cursor marks its row's place when the server issued it: a row that moved or went keeps
  // none, or a later cut there would page from the old place and skip rows.
  const moved = new Set(arrived.map(row => row.id))
  const current = new Map(
    [...held.cursors].filter(([id]) => byId.has(id) && !moved.has(id)),
  )

  const merged: TimelineFeed = {
    ...held,
    items,
    // An empty list had no paging position of its own; a whole list has nothing older.
    nextBefore: held.items.length === 0 || whole ? page.nextBefore : held.nextBefore,
    earlierIds: new Set([...held.earlierIds].filter(id => byId.has(id))),
    arrivals,
    cursors: withCursor(current, page),
  }
  return trim ? capFeed(merged) : merged
}

/**
 * Appends an older page. `idsAtRequest` are the rows held when it was requested: a takedown or
 * retraction that arrived while it was in flight still marks the older rows.
 */
export function appendEarlierPage(
  held: TimelineFeed,
  page: TimelinePage,
  idsAtRequest: ReadonlySet<string>,
): TimelineFeed {
  const have = new Map(held.items.map(row => [row.id, row]))
  const late = held.items.filter(row => !idsAtRequest.has(row.id))
  const older = page.items.filter(row => !have.has(row.id)).map(row => marked(row, late))
  const earlierIds = new Set(held.earlierIds)
  for (const row of older) earlierIds.add(row.id)
  // The held copy wins over this page's: no cursor for one that sits elsewhere in the order.
  const last = page.items[page.items.length - 1]
  const heldLast = last && have.get(last.id)
  const elsewhere = last !== undefined && heldLast !== undefined && !samePlace(heldLast, last)
  return {
    ...held,
    items: [...held.items, ...older].sort(newestFirst),
    nextBefore: page.nextBefore,
    earlierIds,
    cursors: elsewhere ? held.cursors : withCursor(held.cursors, page),
  }
}
