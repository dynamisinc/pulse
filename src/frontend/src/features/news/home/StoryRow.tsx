/**
 * features/news/home/StoryRow.tsx
 * ---------------------------------------------------------------------------
 * One story in a list (news story 15; exported for the section pages, story 16).
 *
 * `variant`:
 *   'row'       kicker, headline, dek, dateline and a small thumbnail when the story has an
 *               image hero (the default; the Latest list and the section pages)
 *   'headline'  headline + dateline only (the rail, the `list-lead` list, category blocks)
 *
 * Presentational and memoized: a burst that adds rows above does not re-render the rows
 * below (NFR-002). The headline is the link to the article permalink. The time is drawn only by
 * `ScenarioDateline` (COR-053). Nothing here reads a flag such as `background` or any count
 * (XC-002); a story is just a story.
 *
 * World: participant. CSS module over skin variables; no COBRA, no default MUI look.
 */

import { memo } from 'react'
import { Link } from 'react-router-dom'
import { resolveSafeMediaUrl } from '@/core/media/player'
import { ScenarioDateline, type ChannelContentSummaryDto } from '@/features/channels'
import { isHostRelativePermalink } from './homeModel'
import styles from './StoryRow.module.css'

export interface StoryRowProps {
  readonly item: ChannelContentSummaryDto
  /** The skin's `dateline.format` id. */
  readonly datelineFormat?: string | null
  readonly variant?: 'row' | 'headline'
}

function StoryRowImpl({ item, datelineFormat, variant = 'row' }: StoryRowProps) {
  const compact = variant === 'headline'
  const thumb = compact || item.hero === null || item.hero.kind === 'document'
    ? undefined
    : resolveSafeMediaUrl(item.hero.kind === 'video' ? item.hero.posterUrl : item.hero.url)
  const showDek = !compact && item.dek !== null && item.dek.trim() !== ''

  return (
    <li className={styles.row} data-variant={variant} data-testid="story-row">
      <article className={styles.article}>
        <div className={styles.text}>
          {!compact && item.kicker !== null && item.kicker.trim() !== '' && (
            <p className={styles.kicker}>{item.kicker}</p>
          )}
          <h3 className={styles.headline}>
            {isHostRelativePermalink(item.permalink)
              ? <Link to={item.permalink} className={styles.link}>{item.headline}</Link>
              : <span className={styles.link}>{item.headline}</span>}
          </h3>
          {showDek && <p className={styles.dek}>{item.dek}</p>}
          <p className={styles.meta}>
            <ScenarioDateline
              scenarioTime={item.publishedScenarioTime}
              updatedScenarioTime={item.updatedScenarioTime}
              format={datelineFormat}
            />
          </p>
        </div>
        {thumb !== undefined && (
          <img className={styles.thumb} src={thumb} alt="" loading="lazy" decoding="async" />
        )}
      </article>
    </li>
  )
}

/** One story row; memoized so a burst above it does not re-render it. */
export const StoryRow = memo(StoryRowImpl)
