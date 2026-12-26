/**
 * features/evaluator/components/timeline/useHeldArrivals.ts
 * ---------------------------------------------------------------------------
 * "N new" holding for the live timeline (story 06, SOC-071 / NFR-001). While the list is
 * scrolled or holds focus, newly arrived rows are kept out of view so nothing moves under the
 * reader; `release()` lets them in. Also produces the polite live-region announcement.
 * State is adjusted during render (React's derived-state pattern), so a held row never paints.
 */

import { useState } from 'react'
import type { TimelineFeed } from '../../services/timelineFeed'
import type { TimelineRow } from '../../services/timelineService'

interface Snapshot {
  key: string
  ids: ReadonlySet<string>
}

export interface HeldArrivals {
  visible: TimelineRow[]
  pending: number
  release: () => void
  /** Changes once per batch of arrivals; `text` is what to announce. */
  announcement: { id: string; text: string }
}

const NO_ROWS: TimelineRow[] = []

function plural(count: number): string {
  return `${count} new ${count === 1 ? 'event' : 'events'}`
}

export function useHeldArrivals(
  feed: TimelineFeed | undefined,
  filtersKey: string,
  holding: boolean,
): HeldArrivals {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [announcement, setAnnouncement] = useState({ id: '', text: '' })

  const items = feed?.items ?? NO_ROWS
  // A filter change or a gap reset starts a new snapshot.
  const key = `${filtersKey}:${feed?.generation ?? 0}`
  const wanted = holding && feed !== undefined

  if (wanted && snapshot?.key !== key) {
    setSnapshot({ key, ids: new Set(items.map(row => row.id)) })
  } else if (!wanted && snapshot !== null) {
    setSnapshot(null)
  }

  const current = wanted && snapshot?.key === key ? snapshot : null
  const visible = current && feed
    ? items.filter(row => current.ids.has(row.id) || feed.earlierIds.has(row.id))
    : items
  const pending = items.length - visible.length

  const settled = wanted ? current !== null : snapshot === null
  if (feed && settled && feed.arrivals.seq > 0) {
    const id = `${key}:${feed.arrivals.seq}`
    if (announcement.id !== id) {
      setAnnouncement({
        id,
        text: pending > 0 ? `${plural(pending)} waiting` : plural(feed.arrivals.count),
      })
    }
  }

  const release = () => {
    setSnapshot({ key, ids: new Set(items.map(row => row.id)) })
  }

  return { visible, pending, release, announcement }
}
