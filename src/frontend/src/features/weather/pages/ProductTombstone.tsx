/**
 * features/weather/pages/ProductTombstone.tsx
 * ---------------------------------------------------------------------------
 * What a RETRACTED product's or forecast's permalink shows (weather-source story 09, #760; XC-010,
 * COR-053): "This product has been withdrawn" with the withdrawal's SCENARIO time, in the Weather
 * Desk skin beneath the masthead (the shell's `ready` state).
 *
 * WHAT IT CANNOT SHOW. Its input is `ChannelContentTombstoneDto`: identity and
 * `retractedScenarioTime` only. The server projects the tombstone that way and the client's live
 * swap on `ContentRetracted` builds the same shape (`useContentItem`), so there is no headline,
 * body, payload or media to leak and nothing here reaches for one. No link to the product, no
 * share.
 * It owns the page's one `h1`, a `note` with the notice, and the time through `ScenarioDateline`.
 * Not colour-only: icon (decorative), words and a dashed heavy border.
 *
 * World: participant. CSS Module over skin variables; no COBRA, no MUI.
 */

import { useContext } from 'react'
import { faFileCircleXmark } from '@fortawesome/free-solid-svg-icons'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import type { ChannelContentTombstoneDto } from '@/features/channels/contract'
import { ScenarioDateline } from '@/features/channels/primitives'
import { SkinContext } from '@/features/channels/skin/skinContext'
import styles from './productPage.module.css'

export interface ProductTombstoneProps {
  readonly tombstone: ChannelContentTombstoneDto
}

/** "product" for a product, "forecast" for a forecast. */
function tombstoneNoun(tombstone: Pick<ChannelContentTombstoneDto, 'kind'>): string {
  return tombstone.kind === 'forecast' ? 'forecast' : 'product'
}

export function ProductTombstone({ tombstone }: ProductTombstoneProps) {
  const format = useContext(SkinContext)?.tokens.dateline.format ?? null
  const noun = tombstoneNoun(tombstone)
  return (
    <article className={styles.page} data-testid="weather-product-tombstone">
      <h1 className={styles.headline}>This {noun} has been withdrawn</h1>
      <div className={styles.tombstone} role="note">
        <p className={styles.tombstoneNotice}>
          <FontAwesomeIcon icon={faFileCircleXmark} aria-hidden="true" />
          <span>This {noun} is no longer available.</span>
        </p>
        <p className={styles.tombstoneTime}>
          Withdrawn{' '}
          <ScenarioDateline scenarioTime={tombstone.retractedScenarioTime} format={format} />
        </p>
      </div>
    </article>
  )
}
