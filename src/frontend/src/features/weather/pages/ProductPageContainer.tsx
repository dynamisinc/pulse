/**
 * features/weather/pages/ProductPageContainer.tsx
 * ---------------------------------------------------------------------------
 * The data half of the permalink page (weather-source story 09, #760): what `WeatherProductSlot`
 * renders. It returns exactly ONE `WeatherPageShell` whose `state` follows the reads (the story 06
 * seam), so the masthead is never mounted before a not-found:
 *
 *   permalink read loading (incl. the unconfirmed cache)  -> state="pending"
 *   unknown / draft / scheduled / other-exercise / wrong kind -> state="not-found" (identical: the
 *                                                            bare participant not-found)
 *   retracted                                             -> state="ready", the TOMBSTONE page
 *                                                            (never the headline or body)
 *   product or forecast                                   -> state="ready", `ProductPage` /
 *                                                            `ForecastPermalinkPage`
 *   read failed, or a payload that fails its guard        -> the channel's own error state (retry)
 *
 * READS (all through the shared axios client; the exercise id only keys the caches, XC-001):
 *  1. `useWeatherProduct`: the permalink, over the foundation's `useContentItem` (fail closed on a
 *     cached published copy, live tombstone swap, the one 404).
 *  2. `useZones`: the zone names. Failure is soft (names fall back to the slug); the page waits for
 *     it to SETTLE so a name does not change under the reader.
 *  3. `useWeatherProductStatus` (products only): the site read of one of the product's zones, for
 *     "replaced / cancelled by". The page waits for it, so a cancelled or replaced product is never
 *     painted "in effect" first; if it is unavailable the page says "status not confirmed"; a
 *     confirmed read that does not list the product says it is not among the current alerts.
 * A forecast needs reads 1 and 2 only.
 *
 * World: participant. No COBRA, no MUI.
 */

import { useMemo, useState, type ReactElement } from 'react'
import { useZones } from '../hooks/useZones'
import {
  useWeatherProduct,
  type UseWeatherProductOptions,
  type WeatherProductReadStatus,
} from '../hooks/useWeatherProduct'
import {
  useWeatherProductStatus,
  type UseWeatherProductStatusOptions,
} from '../hooks/useWeatherProductStatus'
import { WeatherPageShell } from '../layout/WeatherPageShell'
import { WeatherError } from '../layout/WeatherStates'
import { ForecastPermalinkPage } from './ForecastPermalinkPage'
import { ProductPage } from './ProductPage'
import { ProductTombstone } from './ProductTombstone'
import { statusZoneCandidates } from './productPageModel'
import styles from './productPage.module.css'

export interface ProductPageContainerProps {
  readonly outletSlug: string
  readonly contentSlug: string
  /** Test seam: an injected stream connection (stable identity), shared by both live reads. */
  readonly stream?: UseWeatherProductOptions['stream'] & UseWeatherProductStatusOptions['stream']
}

export function ProductPageContainer({
  outletSlug,
  contentSlug,
  stream,
}: ProductPageContainerProps) {
  const read = useWeatherProduct(outletSlug, contentSlug, { stream })
  const zones = useZones()

  // Only a product needs the site read, and only once the zones list has settled (it picks the
  // zones to ask, in order: those the list still has, or all when it failed; a zone that answers
  // 404 is skipped for the next).
  const product = read.product
  const zonesSettled = zones.status !== 'loading'
  const zoneList = zones.zones
  const candidates = useMemo(
    () => product !== undefined && zonesSettled
      ? statusZoneCandidates(product.payload.zoneSlugs, zoneList)
      : undefined,
    [product, zonesSettled, zoneList],
  )
  const status = useWeatherProductStatus(candidates, { stream })

  const renderPage = (): ReactElement => {
    switch (read.status) {
      case 'loading':
        return <WeatherPageShell state="pending" title="Weather" />
      case 'not-found':
        return <WeatherPageShell state="not-found" title="Weather" />
      case 'error':
        return <WeatherError onRetry={read.retry} />
      case 'tombstone': {
        if (read.tombstone === undefined) return <WeatherPageShell state="not-found" title="Weather" />
        const noun = read.tombstone.kind === 'forecast' ? 'forecast' : 'product'
        return (
          <WeatherPageShell state="ready" title={`This ${noun} has been withdrawn`}>
            <ProductTombstone tombstone={read.tombstone} />
          </WeatherPageShell>
        )
      }
      case 'forecast': {
        if (read.forecast === undefined || !zonesSettled) {
          return <WeatherPageShell state="pending" title="Weather" />
        }
        return (
          <WeatherPageShell state="ready" title={read.forecast.headline}>
            <ForecastPermalinkPage forecast={read.forecast} zones={zones.zones} />
          </WeatherPageShell>
        )
      }
      case 'product': {
        if (product === undefined || !zonesSettled || status.status === 'loading') {
          return <WeatherPageShell state="pending" title="Weather" />
        }
        return (
          <WeatherPageShell state="ready" title={product.headline}>
            <ProductPage
              product={product}
              zones={zones.zones}
              site={status.site ?? null}
              statusZoneSlug={status.zoneSlug}
            />
          </WeatherPageShell>
        )
      }
    }
  }

  // One persistent polite status region, a SIBLING of the shell so it survives the product ->
  // tombstone swap that a live retraction causes (the tombstone is a fresh article, so nothing in
  // it would be announced).
  return (
    <>
      <WithdrawnAnnouncer
        key={`${outletSlug}/${contentSlug}`}
        status={read.status}
        kind={read.tombstone?.kind}
      />
      {renderPage()}
    </>
  )
}

/**
 * Announces "This product has been withdrawn" ONCE, and only when an open product or forecast
 * becomes a tombstone (a live `ContentRetracted`). A page that first loads as a tombstone says
 * nothing here (its own `h1` is the first thing read), and the text is never written twice. The
 * region is always mounted and starts empty; leaving the tombstone (a restore) clears it. An
 * error or loading state in between (the article withheld after a stream gap) does not forget
 * that the reader had the article open. Keyed by permalink, so another page starts clean.
 */
function WithdrawnAnnouncer({ status, kind }: {
  readonly status: WeatherProductReadStatus
  readonly kind: string | undefined
}) {
  const [previous, setPrevious] = useState(status)
  // Whether the reader has had the article and it has not been replaced by another outcome.
  const [wasOpen, setWasOpen] = useState(status === 'product' || status === 'forecast')
  const [message, setMessage] = useState('')
  if (status !== previous) {
    setPrevious(status)
    if (status === 'product' || status === 'forecast') setWasOpen(true)
    else if (status === 'tombstone' || status === 'not-found') setWasOpen(false)
    if (status === 'tombstone' && wasOpen) {
      setMessage(`This ${kind === 'forecast' ? 'forecast' : 'product'} has been withdrawn`)
    } else if (status !== 'tombstone') {
      setMessage('')
    }
  }
  return (
    <span role="status" className={styles.srOnly} data-testid="weather-withdrawn-region">
      {message}
    </span>
  )
}
