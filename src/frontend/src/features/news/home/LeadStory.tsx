/**
 * features/news/home/LeadStory.tsx
 * ---------------------------------------------------------------------------
 * The outlet home's lead story (news story 15; D3-P2 `homeLead`; exported for story 16).
 *
 *   variant 'text'   kicker, headline + dek, dateline (and the hero image when there is one)
 *   variant 'video'  a video hero as a THUMBNAIL with a play affordance. It never autoplays and
 *                    never mounts a `<video>`: the thumbnail links to the article, whose body
 *                    carries the real player. Poster missing: a tinted block (skin player tint).
 *
 * The caller (`OutletHome`) resolves the skin's `homeLead` first (`resolveLeadMode`), so this
 * component never has to guess whether a video exists. An optional `breaking` node (the shared
 * 07 BreakingBanner, injected) renders ABOVE the lead; nothing when absent (no platform badge).
 *
 * XC-002: nothing here distinguishes a Background item. Times only via `ScenarioDateline`.
 *
 * World: participant. CSS module over skin variables; FontAwesome icon.
 */

import type { ReactNode, Ref } from 'react'
import { Link } from 'react-router-dom'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faPlay } from '@fortawesome/free-solid-svg-icons'
import { resolveSafeMediaUrl } from '@/core/media/player'
import { ScenarioDateline, type ChannelContentSummaryDto } from '@/features/channels'
import { isHostRelativePermalink } from './homeModel'
import styles from './LeadStory.module.css'

export interface LeadStoryProps {
  readonly item: ChannelContentSummaryDto
  /** `'video'` only when `item.hero` is a video (else it is drawn as text). */
  readonly variant?: 'text' | 'video'
  readonly datelineFormat?: string | null
  /** The injected breaking banner, drawn above the lead. */
  readonly breaking?: ReactNode
  /** The headline element, so the page can move focus to it (after a new-stories merge). */
  readonly headingRef?: Ref<HTMLHeadingElement>
}

function formatDuration(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds))
  const m = Math.floor(whole / 60)
  const s = String(whole % 60).padStart(2, '0')
  return `${m}:${s}`
}

export function LeadStory({ item, variant = 'text', datelineFormat, breaking, headingRef }: LeadStoryProps) {
  const linkable = isHostRelativePermalink(item.permalink)
  const hero = item.hero
  const isVideo = variant === 'video' && hero !== null && hero.kind === 'video'
  const imageUrl = !isVideo && hero !== null && hero.kind === 'image'
    ? resolveSafeMediaUrl(hero.url)
    : undefined
  const poster = isVideo ? resolveSafeMediaUrl(hero.posterUrl) : undefined

  return (
    <article className={styles.lead} data-testid="lead-story" data-lead-variant={isVideo ? 'video' : 'text'}>
      {breaking}
      {isVideo && hero !== null && linkable && (
        <Link
          to={item.permalink}
          className={styles.thumb}
          data-testid="lead-video-thumb"
          aria-hidden="true"
          tabIndex={-1}
        >
          {poster !== undefined && <img className={styles.poster} src={poster} alt="" />}
          <span className={styles.play}>
            <FontAwesomeIcon icon={faPlay} />
          </span>
          {hero.durationSec !== null && (
            <span className={styles.duration}>{formatDuration(hero.durationSec)}</span>
          )}
        </Link>
      )}
      {imageUrl !== undefined && hero !== null && (
        <img className={styles.image} src={imageUrl} alt={hero.alt} />
      )}
      {item.kicker !== null && item.kicker.trim() !== '' && <p className={styles.kicker}>{item.kicker}</p>}
      <h2 ref={headingRef} tabIndex={-1} className={styles.headline}>
        {linkable
          ? (
            <Link to={item.permalink} className={styles.link}>
              {isVideo && <><span className={styles.srOnly}>Video:</span>{' '}</>}
              {item.headline}
            </Link>
          )
          : <span className={styles.link}>{item.headline}</span>}
      </h2>
      {item.dek !== null && item.dek.trim() !== '' && <p className={styles.dek}>{item.dek}</p>}
      <p className={styles.meta}>
        <ScenarioDateline
          scenarioTime={item.publishedScenarioTime}
          updatedScenarioTime={item.updatedScenarioTime}
          format={datelineFormat}
        />
      </p>
    </article>
  )
}
