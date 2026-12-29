/**
 * features/weather/pages/ProductPage.tsx
 * ---------------------------------------------------------------------------
 * The weather PRODUCT permalink, `/weather/:outletSlug/:contentSlug` for a `weather_product`
 * (weather-source story 09, #760; WX-010, WX-013, WX-022, D4-009/010/012, XC-004, COR-053).
 * PRESENTATION of one published, guarded product: it fetches nothing (`ProductPageContainer`
 * owns the reads and the page seam), so it renders on fixtures too.
 *
 * ANATOMY (D4-010: the headline is the SAME string as the alert and the `@WeatherDesk` post)
 *   header     SeverityChip, the headline as the page's one `h1` (verbatim: no transform, no
 *              truncation), the state banner (`ProductStanding`), the supersession links
 *   times      Issued / Effective / Expires (`ProductTimes`, scenario time)
 *   impact     the IBW grid, when present
 *   text       the monospace NWS product text (`ProductText`; the narrative is plain text)
 *   areas      the affected zone names (zones list; a zone no longer listed keeps a readable name)
 *   imagery    each image through `ProductImagery`, which ALWAYS reserves the EXERCISE watermark
 *              slot and applies the exercise bands; alt text is required by `ContentMedia`.
 *   mark       a WARNING product with no imagery reserves the same `WatermarkSlot` in its own
 *              row at the foot of the page (NFR-008 names weather warning products; story 14),
 *              so a text-only warning still carries EXERCISE when the banners are off.
 *   changes    the visible `update` / `correction` revisions, scenario time + their notes. A silent
 *              rewrite has no revision entry and so shows nothing (FC-9.5).
 *
 * STATE (the Critical rule). Where the product stands comes from `productPageModel.productStanding`
 * over the CONFIRMED site read's row for this product (sticky `cancelled` / `supersededBy`, a
 * `cancel` product is a notice), with the window recomputed from ONE scenario-now snapshot only
 * under a real scenario clock (CR-001: never from a wall-mirroring clock). When the row is not
 * known the page says "status not confirmed", never "in effect".
 *
 * TELEMETRY. `useContentViewTelemetry(product, { extraPayload: { productType } })`: one
 * `article_view` per session + item (real content id) with `payload.kind: weather_product` and the
 * allow-listed `productType`, plus a best-effort `content_dwell`. The client emits nothing for the
 * server-side issuance events (no double count).
 *
 * World: participant. No COBRA, no MUI.
 */

import { useContext } from 'react'
import { Link } from 'react-router-dom'
import { scenarioNow as readScenarioNow, useScenarioTime } from '@/core/clock'
import { isWallMirroringExerciseClock } from '@/core/clock/exerciseClock'
import { useExerciseContext } from '@/core/exerciseContext'
import { useContentViewTelemetry } from '@/features/channels/data'
import { ScenarioDateline, WatermarkSlot } from '@/features/channels/primitives'
import { SkinContext } from '@/features/channels/skin/skinContext'
import type { WeatherProductDto, WeatherSiteDto, WeatherZoneDto } from '@/features/weather/contract'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faPenNib } from '@fortawesome/free-solid-svg-icons'
import { IbwGrid, ProductImagery, ProductText, ProductTimes, SeverityChip } from '../components/product'
import { weatherZonePath } from '../routes/paths'
import { ProductStanding } from './ProductStanding'
import {
  findProductRow,
  productStanding,
  relatedLinks,
  revisionNote,
  visibleRevisions,
  zoneNamesFor,
} from './productPageModel'
import styles from './productPage.module.css'

export interface ProductPageProps {
  readonly product: WeatherProductDto
  /** The zones list (names), or undefined while it is unavailable. */
  readonly zones: readonly WeatherZoneDto[] | undefined
  /** The CONFIRMED site read that lists this product's zone, or null when none is available. */
  readonly site: WeatherSiteDto | null
  /** The zone whose current alerts the "status not confirmed" banner links to. */
  readonly statusZoneSlug?: string
}

export function ProductPage({ product, zones, site, statusZoneSlug }: ProductPageProps) {
  // The hook reads identity only (id, state, channel, kind); the payload is spread to an anonymous
  // object because the narrowed payload interface has no index signature.
  useContentViewTelemetry(
    { ...product, payload: { ...product.payload } },
    { extraPayload: { productType: product.payload.productType } },
  )

  const { timeZone } = useExerciseContext()
  // `useScenarioTime` is the re-render trigger (clock change + 30 s tick); the instant itself is
  // read fresh below, because its snapshot may predate a clock that synced after mount.
  useScenarioTime(timeZone)
  // CR-001 (COR-053): window states are recomputed ONLY under a real scenario clock. A clock that
  // mirrors wall time (not started, first read not landed, /clock failing, mock mode) is not
  // scenario time: using it would expire or defer the product by the wall date. Then, and when the
  // server knows no scenario time, the server's state stands exactly.
  const noScenarioTime = site !== null && site.nowScenarioTime === null
  const scenarioNow = noScenarioTime || isWallMirroringExerciseClock() ? null : readScenarioNow()
  const format = useContext(SkinContext)?.tokens.dateline.format ?? null

  const { payload } = product
  const row = site === null ? null : findProductRow(site.products, product)
  const standing = productStanding({ product, row, siteConfirmed: site !== null, scenarioNow })
  const links = relatedLinks(product, row, site?.products ?? [])
  const zoneNames = zoneNamesFor(payload.zoneSlugs, zones)
  const revisions = visibleRevisions(product.revisions)

  return (
    <article
      className={styles.page}
      data-testid="weather-product-page"
      data-product-type={payload.productType}
    >
      <header className={styles.head}>
        <div>
          <SeverityChip productType={payload.productType} />
        </div>
        <h1 className={styles.headline}>{product.headline}</h1>
        <ProductStanding
          standing={standing}
          zoneHref={statusZoneSlug === undefined ? undefined : weatherZonePath(statusZoneSlug)}
        />
        {links.length > 0 && (
          <nav aria-label="Related products" data-testid="weather-product-related">
            <ul className={styles.related}>
              {links.map(link => (
                <li key={link.key}>
                  <Link to={link.permalink} className={styles.link}>{link.text}</Link>
                </li>
              ))}
            </ul>
          </nav>
        )}
        <ProductTimes
          issuedScenarioTime={product.publishedScenarioTime}
          effectiveScenarioTime={payload.effectiveScenarioTime}
          expiresScenarioTime={payload.expiresScenarioTime}
          format={format}
        />
      </header>

      {payload.ibw !== null && (
        <section className={styles.section} aria-labelledby="weather-product-impact">
          <h2 id="weather-product-impact" className={styles.sectionHeading}>What to expect</h2>
          <IbwGrid ibw={payload.ibw} />
        </section>
      )}

      <section className={styles.section} aria-labelledby="weather-product-text">
        <h2 id="weather-product-text" className={styles.sectionHeading}>Product text</h2>
        <ProductText product={product} />
      </section>

      {zoneNames.length > 0 && (
        <section className={styles.section} aria-labelledby="weather-product-areas" data-testid="weather-product-areas">
          <h2 id="weather-product-areas" className={styles.sectionHeading}>Areas affected</h2>
          <ul className={styles.zoneList}>
            {zoneNames.map((name, index) => (
              <li key={`${index}-${name}`}>{name}</li>
            ))}
          </ul>
        </section>
      )}

      {product.media.length > 0 && (
        <section className={styles.section} aria-labelledby="weather-product-imagery" data-testid="weather-product-imagery">
          <h2 id="weather-product-imagery" className={styles.sectionHeading}>Imagery</h2>
          <ul className={styles.imageList}>
            {product.media.map(media => (
              <li key={media.id}>
                <ProductImagery media={media} />
              </li>
            ))}
          </ul>
        </section>
      )}

      {revisions.length > 0 && (
        <section className={styles.section} aria-labelledby="weather-product-changes" data-testid="weather-product-changes">
          <h2 id="weather-product-changes" className={styles.sectionHeading}>Changes to this product</h2>
          <ol className={styles.revisionList}>
            {revisions.map(revision => {
              const note = revisionNote(revision)
              return (
                <li
                  key={revision.number}
                  className={styles.revision}
                  data-revision-kind={revision.kind}
                >
                  <p className={styles.revisionHead}>
                    <FontAwesomeIcon icon={faPenNib} aria-hidden="true" />
                    <span>{revision.kind === 'correction' ? 'Correction' : 'Update'}</span>
                    <ScenarioDateline scenarioTime={revision.scenarioTime} format={format} />
                  </p>
                  {note !== null && <p className={styles.revisionNote}>{note}</p>}
                </li>
              )
            })}
          </ol>
        </section>
      )}

      {payload.productType === 'warning' && product.media.length === 0 && (
        // Its own row, so the absolutely positioned chip never covers the product's words.
        <div style={{ position: 'relative', minHeight: '2.5rem' }} data-testid="weather-product-mark">
          <WatermarkSlot />
        </div>
      )}
    </article>
  )
}
