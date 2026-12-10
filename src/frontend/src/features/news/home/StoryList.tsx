/**
 * features/news/home/StoryList.tsx
 * ---------------------------------------------------------------------------
 * A list of stories (news story 15; exported for the section pages, story 16). Draws at most
 * `limit` rows when given (the bounded render that keeps a publish burst smooth, NFR-002).
 * Newest-first ordering is the caller's job (`publishedNewestFirst`); this component never
 * reorders. Renders nothing for an empty list, so a block with no stories simply is not there.
 *
 * Name the list with `aria-labelledby` (the section heading's id) or `aria-label`.
 *
 * World: participant. CSS module over skin variables.
 */

import type { ChannelContentSummaryDto } from '@/features/channels'
import { StoryRow } from './StoryRow'
import styles from './StoryList.module.css'

export interface StoryListProps {
  readonly items: readonly ChannelContentSummaryDto[]
  readonly datelineFormat?: string | null
  readonly variant?: 'row' | 'headline'
  /** Draw at most this many rows. */
  readonly limit?: number
  readonly 'aria-labelledby'?: string
  readonly 'aria-label'?: string
}

export function StoryList({
  items,
  datelineFormat,
  variant = 'row',
  limit,
  'aria-labelledby': labelledBy,
  'aria-label': label,
}: StoryListProps) {
  if (items.length === 0) return null
  const shown = limit === undefined ? items : items.slice(0, Math.max(0, limit))
  return (
    <ul className={styles.list} aria-labelledby={labelledBy} aria-label={label} data-testid="story-list">
      {shown.map(item => (
        <StoryRow key={item.id} item={item} datelineFormat={datelineFormat} variant={variant} />
      ))}
    </ul>
  )
}
