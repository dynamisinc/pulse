/**
 * features/news/article/HeadBlock.tsx
 * ---------------------------------------------------------------------------
 * The article head (news-network 04; NWS-010, NWS-011, COR-053, D3-P1 slots 4 and 5):
 *
 *   kicker (optional)        skin case / family (`ext.news.kickerCase`, `type.kickerFamily`)
 *   headline                 the page's ONE `h1`
 *   dek (optional)
 *   byline · dateline · share
 *
 * BYLINE comes from `item.byline.name` through `skin.byline.format`; absent means nothing,
 * no placeholder. DATELINE is `ScenarioDateline` (F14) and nothing else: the only way a time
 * reaches this page, in the exercise zone, with the "Updated" stamp only when the item has
 * one. The wire place ("FAIRHAVEN, Fulton County (NW) —") is `payload.dateline`, shown as a
 * lead-in. SHARE is an injected slot (story 09's `ShareBar`); empty renders nothing.
 *
 * Presentational and skin-only (CSS variables from the enclosing `OutletSkinScope`).
 * World: participant. No COBRA, no MUI.
 */

import type { ChannelContentDto, OutletSkinTokens } from '@/features/channels'
import { ScenarioDateline } from '@/features/channels'
import type { ArticleSlotComponent } from './articleTypes'
import { datelinePlace, formatByline, kickerCase } from './headModel'
import { SlotBoundary } from './SlotBoundary'
import styles from './HeadBlock.module.css'

export interface HeadBlockProps {
  readonly item: ChannelContentDto
  readonly skin: OutletSkinTokens
  /** Slot 5's share control (story 09). Absent renders nothing. */
  readonly share?: ArticleSlotComponent
}

export function HeadBlock({ item, skin, share: Share }: HeadBlockProps) {
  const kicker = item.kicker?.trim() ?? ''
  const dek = item.dek?.trim() ?? ''
  const byline = formatByline(item.byline, skin.byline.format)
  const place = datelinePlace(item.payload)

  return (
    <div className={styles.head} data-article-head>
      {kicker !== '' && (
        <p className={styles.kicker} data-kicker-case={kickerCase(skin.ext)} data-article-kicker>
          {kicker}
        </p>
      )}
      <h1 className={styles.headline}>{item.headline}</h1>
      {dek !== '' && (
        <p className={styles.dek} data-article-dek>
          {dek}
        </p>
      )}
      <div className={styles.meta} data-article-meta>
        {byline !== null && (
          <p className={styles.byline} data-article-byline>
            {byline}
          </p>
        )}
        <p className={styles.stamp}>
          {place !== null && <span className={styles.place} data-article-place>{place} </span>}
          <ScenarioDateline
            scenarioTime={item.publishedScenarioTime}
            updatedScenarioTime={item.updatedScenarioTime}
            format={skin.dateline.format}
          />
        </p>
        {Share !== undefined && (
          <div className={styles.share} data-article-share>
            <SlotBoundary slot="share" key={item.id}><Share item={item} skin={skin} /></SlotBoundary>
          </div>
        )}
      </div>
    </div>
  )
}
