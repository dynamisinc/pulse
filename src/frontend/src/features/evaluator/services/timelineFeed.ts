/**
 * features/evaluator/services/timelineFeed.ts
 * ---------------------------------------------------------------------------
 * Pure merge rules for the live timeline (evaluation-timeline story 06): what the client HOLDS
 * after a newest-page poll or a "Load earlier" page. STAFF world, no React.
 *
 *  - Rows merge by `id`; the incoming copy wins.
 *  - A newly arrived `takedown` / `content_retracted` row also marks the original already held.
 *  - A newest page that shares no row with what is held means rows were missed: the list resets
 *    to that page rather than leaving a silent gap (`generation` bumps).
 */

import type { TimelinePage, TimelineRow } from './timelineService'

export interface TimelineFeed {
  items: TimelineRow[]
  nextBefore: string | null
  /** Bumps on every gap reset. */
  generation: number
  /** The last batch of rows a newest-page read added; `seq` bumps per batch. */
  arrivals: { seq: number; count: number }
  /** Rows that came from "Load earlier": they are never held back as "new". */
  earlierIds: ReadonlySet<string>
}

function newestFirst(a: TimelineRow, b: TimelineRow): number {
  const scenario = Date.parse(b.scenarioTime) - Date.parse(a.scenarioTime)
  if (scenario !== 0) return scenario
  if (a.wallClockTime !== b.wallClockTime) {
    if (a.wallClockTime === null) return 1
    if (b.wallClockTime === null) return -1
    const wall = Date.parse(b.wallClockTime) - Date.parse(a.wallClockTime)
    if (wall !== 0) return wall
  }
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

/** Folds a newest-page read into what is held. */
export function mergeNewestPage(held: TimelineFeed | undefined, page: TimelinePage): TimelineFeed {
  if (held === undefined) {
    return {
      items: page.items,
      nextBefore: page.nextBefore,
      generation: 0,
      arrivals: { seq: 0, count: 0 },
      earlierIds: new Set(),
    }
  }

  const byId = new Map(held.items.map(row => [row.id, row]))
  const arrived = page.items.filter(row => !byId.has(row.id))
  const arrivals = arrived.length > 0
    ? { seq: held.arrivals.seq + 1, count: arrived.length }
    : held.arrivals

  const overlaps = arrived.length < page.items.length
  if (!overlaps && held.items.length > 0) {
    return {
      items: page.items,
      nextBefore: page.nextBefore,
      generation: held.generation + 1,
      arrivals,
      earlierIds: new Set(),
    }
  }

  // Rows in the page already carry the server's flags; only the others need marking.
  const inPage = new Set(page.items.map(row => row.id))
  for (const row of page.items) byId.set(row.id, keep(byId.get(row.id), row))
  const items = [...byId.values()]
    .map(row => (inPage.has(row.id) ? row : marked(row, arrived)))
    .sort(newestFirst)

  return {
    ...held,
    items,
    // An empty list had no paging position of its own.
    nextBefore: held.items.length === 0 ? page.nextBefore : held.nextBefore,
    arrivals,
  }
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
  const have = new Set(held.items.map(row => row.id))
  const late = held.items.filter(row => !idsAtRequest.has(row.id))
  const older = page.items.filter(row => !have.has(row.id)).map(row => marked(row, late))
  const earlierIds = new Set(held.earlierIds)
  for (const row of older) earlierIds.add(row.id)
  return {
    ...held,
    items: [...held.items, ...older].sort(newestFirst),
    nextBefore: page.nextBefore,
    earlierIds,
  }
}
