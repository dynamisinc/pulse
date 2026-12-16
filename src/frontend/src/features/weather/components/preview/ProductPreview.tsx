/**
 * features/weather/components/preview/ProductPreview.tsx
 * ---------------------------------------------------------------------------
 * The PARTICIPANT-world half of the product editor's live preview (weather-source story 11, AC
 * "Live participant preview"; COR-041). It renders the REAL story 07 pieces (`SeverityChip`,
 * `ProductTimes`, `IbwGrid`, `ProductImagery`, `ProductText`) inside the outlet's skin scope, from
 * the draft as it stands, so the NWS furniture (`...HEADLINE...`, `&&`, `$$`) is visible while the
 * controller types. The staff frame around it lives in `staff/components/PreviewFrame.tsx`.
 *
 * It takes the participant-safe PROJECTION and the foundation's headline / narrative / media: it
 * has no way to receive the staff `delivery` block, a content id or a wall-clock value, so it
 * cannot show one (XC-002, COR-053). Instants are rendered by `ProductTimes` (`ScenarioDateline`),
 * and a time that is not yet set is simply left out. The headline is rendered exactly as typed.
 *
 * World: participant. CSS Module over skin variables; no COBRA, no MUI, no wall clock.
 */

import { OutletSkinScope } from '@/features/channels/skin'
import { isIsoScenarioTime } from '@/features/channels/contract'
import type { ContentMediaDto, OutletDto } from '@/features/channels/contract'
import type { WeatherProductProjection } from '@/features/weather/contract'
import {
  IbwGrid,
  ProductImagery,
  ProductText,
  ProductTimes,
  SeverityChip,
} from '../product'
import styles from './preview.module.css'

export interface ProductPreviewProps {
  readonly outlet: Pick<OutletDto, 'slug' | 'skinKey' | 'skinOverrides'>
  readonly headline: string
  /** The narrative, plain text (the product's `bodyHtml`). */
  readonly narrative: string
  /** `null` until a product type and hazard are chosen. */
  readonly projection: WeatherProductProjection | null
  readonly hero: ContentMediaDto | null
}

export function ProductPreview(props: ProductPreviewProps) {
  const { outlet, headline, narrative, projection, hero } = props
  return (
    <OutletSkinScope outlet={outlet}>
      <article className={styles.stage} data-testid="weather-preview-product">
        {projection === null ? (
          <p className={styles.hint} data-testid="weather-preview-incomplete">
            Choose a product type and a hazard to see the product.
          </p>
        ) : (
          <>
            <div><SeverityChip productType={projection.productType} /></div>
            {headline.trim() === ''
              ? <p className={styles.placeholder}>The headline appears here.</p>
              : <h2 className={styles.headline} data-testid="weather-preview-headline">{headline}</h2>}
            {isIsoScenarioTime(projection.effectiveScenarioTime)
              && isIsoScenarioTime(projection.expiresScenarioTime)
              ? (
                <ProductTimes
                  effectiveScenarioTime={projection.effectiveScenarioTime}
                  expiresScenarioTime={projection.expiresScenarioTime}
                />
              )
              : <p className={styles.placeholder}>Set effective and expires to see the times.</p>}
            <IbwGrid ibw={projection.ibw} />
            {hero !== null ? <ProductImagery media={hero} /> : null}
            <ProductText
              product={{ headline, bodyHtml: narrative, payload: { actions: projection.actions } }}
            />
          </>
        )}
      </article>
    </OutletSkinScope>
  )
}
