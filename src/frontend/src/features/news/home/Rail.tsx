/**
 * features/news/home/Rail.tsx
 * ---------------------------------------------------------------------------
 * The 340px side rail (news story 15; D3-P2 `layout.rail`). `OutletHome` places it beside the
 * main column at >= 1024px and below it on mobile; this component is just the rail's content: a
 * short headline list of the outlet's latest stories. It never carries platform widgets or
 * telemetry-derived content (no "most read", no counts; NWS-030 invisibility). Renders nothing
 * when there is nothing to list.
 *
 * World: participant. CSS module over skin variables.
 */

import { useId } from 'react'
import type { ChannelContentSummaryDto } from '@/features/channels'
import { RAIL_LIMIT } from './homeModel'
import { StoryList } from './StoryList'
import styles from './Rail.module.css'

export interface RailProps {
  readonly items: readonly ChannelContentSummaryDto[]
  readonly datelineFormat?: string | null
}

export function Rail({ items, datelineFormat }: RailProps) {
  const headingId = useId()
  if (items.length === 0) return null
  return (
    <aside className={styles.rail} aria-labelledby={headingId} data-testid="home-rail">
      <h2 id={headingId} className={styles.heading}>More headlines</h2>
      <StoryList
        items={items}
        datelineFormat={datelineFormat}
        variant="headline"
        limit={RAIL_LIMIT}
        aria-labelledby={headingId}
      />
    </aside>
  )
}
