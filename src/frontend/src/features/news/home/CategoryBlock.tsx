/**
 * features/news/home/CategoryBlock.tsx
 * ---------------------------------------------------------------------------
 * One outlet category on the home (news story 15; NWS-003): the category's own name as an `h2`
 * linking to its section page, then its latest few stories. Renders nothing when the category
 * has no stories (hidden when empty). The category name is the outlet's own display string.
 *
 * World: participant. CSS module over skin variables.
 */

import { useId } from 'react'
import { Link } from 'react-router-dom'
import type { ChannelContentSummaryDto } from '@/features/channels'
import { newsSectionPath } from '../masthead/mastheadModel'
import { StoryList } from './StoryList'
import styles from './CategoryBlock.module.css'

export interface CategoryBlockProps {
  readonly outletSlug: string
  readonly category: string
  readonly items: readonly ChannelContentSummaryDto[]
  readonly datelineFormat?: string | null
}

export function CategoryBlock({ outletSlug, category, items, datelineFormat }: CategoryBlockProps) {
  const headingId = useId()
  if (items.length === 0) return null
  return (
    <section className={styles.block} aria-labelledby={headingId} data-testid="category-block">
      <h2 id={headingId} className={styles.heading}>
        <Link to={newsSectionPath(outletSlug, category)} className={styles.link}>{category}</Link>
      </h2>
      <StoryList
        items={items}
        datelineFormat={datelineFormat}
        variant="headline"
        aria-labelledby={headingId}
      />
    </section>
  )
}
