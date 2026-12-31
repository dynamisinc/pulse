/**
 * features/evaluator/components/timeline/useHeldArrivals.ts
 * ---------------------------------------------------------------------------
 * "N new" holding for the live timeline (story 06, SOC-071 / NFR-001). While the list is
 * scrolled or holds focus, what is on screen stays put:
 *  - newly arrived rows wait out of view until `release()`;
 *  - no row on screen is removed (row cap, dropped rows), though its flags still update;
 *  - a row whose kind or position changed is an arrival: its old copy stays until `release()`
 *    and it counts in "N new";
 *  - a gap reset (`jumped`) keeps the old list until `release()`;
 *  - rows from "Load earlier" come in, since the reader asked for them, and so does a note the
 *    reader just saved (`ownIds`).
 * Also produces the polite live-region announcement. State is adjusted during render (React's
 * derived-state pattern), so a held row never paints.
 */

import { useState } from 'react'
import {
  capFeed,
  newestFirst,
  samePlace,
  type TimelineFeed,
} from '../../services/timelineFeed'
import type { TimelineRow } from '../../services/timelineService'

interface Snapshot {
  filtersKey: string
  generation: number
  rows: TimelineRow[]
  nextBefore: string | null
  /** "Load earlier" rows already accounted for: one trimmed on release must not come back. */
  earlierSeen: ReadonlySet<string>
}

export interface HeldArrivals {
  visible: TimelineRow[]
  pending: number
  /** The list reset past what is on screen; the old rows are still shown. */
  jumped: boolean
  /** The older-page cursor that goes with `visible`. */
  nextBefore: string | null
  release: () => void
  /** Changes once per batch of arrivals; `text` is what to announce. */
  announcement: { id: string; text: string }
}

const NO_ROWS: TimelineRow[] = []

function plural(count: number): string {
  return `${count} new ${count === 1 ? 'event' : 'events'}`
}

function snapshotOf(filtersKey: string, feed: TimelineFeed): Snapshot {
  return {
    filtersKey,
    generation: feed.generation,
    rows: feed.items,
    nextBefore: feed.nextBefore,
    earlierSeen: feed.earlierIds,
  }
}

/** The held rows brought up to date, or `held` itself when nothing about them changed. */
function synced(held: Snapshot, feed: TimelineFeed): Snapshot {
  const current = new Map(feed.items.map(row => [row.id, row]))
  const shown = new Set(held.rows.map(row => row.id))
  const rows = held.rows.map(row => {
    const latest = current.get(row.id)
    return latest !== undefined && samePlace(row, latest) ? latest : row
  })
  const asked = feed.items.filter(row => !shown.has(row.id) && (
    feed.ownIds.has(row.id)
    || (feed.earlierIds.has(row.id) && !held.earlierSeen.has(row.id))
  ))
  const changed = asked.length > 0
    || rows.some((row, index) => row !== held.rows[index])
    || held.nextBefore !== feed.nextBefore
  if (!changed) return held
  return {
    ...held,
    rows: asked.length > 0 ? [...rows, ...asked].sort(newestFirst) : rows,
    nextBefore: feed.nextBefore,
    earlierSeen: feed.earlierIds,
  }
}

export function useHeldArrivals(
  feed: TimelineFeed | undefined,
  filtersKey: string,
  holding: boolean,
): HeldArrivals {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [announcement, setAnnouncement] = useState({ id: '', text: '' })

  let next: Snapshot | null = null
  if (holding && feed !== undefined) {
    if (snapshot?.filtersKey !== filtersKey) next = snapshotOf(filtersKey, feed)
    else next = snapshot.generation === feed.generation ? synced(snapshot, feed) : snapshot
  }
  if (next !== snapshot) setSnapshot(next)

  const jumped = next !== null && feed !== undefined && next.generation !== feed.generation
  const visible = next ? next.rows : feed?.items ?? NO_ROWS
  let pending = 0
  if (next && feed) {
    const shown = new Map(next.rows.map(row => [row.id, row]))
    pending = capFeed(feed).items.filter(row => {
      const onScreen = shown.get(row.id)
      return onScreen === undefined || !samePlace(onScreen, row)
    }).length
  }

  if (feed && next === snapshot && feed.arrivals.seq > 0) {
    const id = `${filtersKey}:${feed.generation}:${feed.arrivals.seq}`
    if (announcement.id !== id) {
      let text = plural(feed.arrivals.count)
      if (jumped) text = 'Timeline jumped ahead. Newer events waiting'
      else if (pending > 0) text = `${plural(pending)} waiting`
      setAnnouncement({ id, text })
    }
  }

  const release = () => {
    if (feed) setSnapshot(snapshotOf(filtersKey, capFeed(feed)))
  }

  return {
    visible,
    pending,
    jumped,
    nextBefore: next ? next.nextBefore : feed?.nextBefore ?? null,
    release,
    announcement,
  }
}
