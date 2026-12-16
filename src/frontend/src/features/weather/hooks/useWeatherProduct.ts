/**
 * features/weather/hooks/useWeatherProduct.ts
 * ---------------------------------------------------------------------------
 * The permalink read for a weather product or forecast (weather-source story 09, #760; WX-010,
 * WX-013, XC-001/002, XC-010). A thin, narrowing wrapper over the foundation's `useContentItem`
 * (F15): it does NOT fetch, cache or merge anything itself, so every guarantee of that hook holds
 * here unchanged:
 *
 *   - FAIL CLOSED on a cached published copy. A cached item is not exposed until a read that
 *     started after this mount has succeeded (`readConfirmation.ts`), so a product retracted while
 *     the reader was away can never show from the cache.
 *   - A retraction heard on the stream swaps the cached item for its TOMBSTONE at once and cancels
 *     any in-flight read, so the headline and body are never shown after a withdrawal.
 *   - ONE 404 (unknown, draft, scheduled, another exercise, disabled): `not-found`.
 *
 * What this adds is the weather narrowing, and it fails closed too:
 *
 *   `loading`    first (confirming) read in flight
 *   `product`    a published `weather_product`, payload guarded (`isWeatherProductDto`)
 *   `forecast`   a published `forecast`, payload guarded (`isForecastDto`)
 *   `tombstone`  the retracted item (XC-010): the page shows the withdrawn notice, never a body
 *   `not-found`  the foundation's not-found, OR an item that is not a weather product / forecast,
 *                OR an item whose permalink is not the one requested (a response for another
 *                permalink is never rendered)
 *   `error`      the read failed, or a weather item's payload fails its guard (never rendered)
 *
 * Isolation: the exercise id only keys the cache (inside `useContentItem`); nothing here sends it.
 *
 * World: participant. No UI.
 */

import { useMemo } from 'react'
import {
  useContentItem,
  type ChannelContentTombstoneDto,
  type UseContentItemOptions,
} from '@/features/channels'
import { isForecastDto, isWeatherProductDto } from '../contract/guards'
import type { ForecastDto, WeatherProductDto } from '../contract/types'
// Mock mode: registers the product permalinks the site fixtures link to (a side effect).
import '../mocks'

export type WeatherProductReadStatus =
  | 'loading'
  | 'product'
  | 'forecast'
  | 'tombstone'
  | 'not-found'
  | 'error'

export interface UseWeatherProductResult {
  readonly status: WeatherProductReadStatus
  /** Set when `status` is `product`. */
  readonly product: WeatherProductDto | undefined
  /** Set when `status` is `forecast`. */
  readonly forecast: ForecastDto | undefined
  /** Set when `status` is `tombstone`. */
  readonly tombstone: ChannelContentTombstoneDto | undefined
  readonly retry: () => void
}

export interface UseWeatherProductOptions {
  /** Test seam: an injected stream connection (stable identity). */
  readonly stream?: UseContentItemOptions['stream']
}

export function useWeatherProduct(
  outletSlug: string,
  contentSlug: string,
  options: UseWeatherProductOptions = {},
): UseWeatherProductResult {
  const read = useContentItem('weather', outletSlug, contentSlug, { stream: options.stream })
  const { status, item, tombstone, refetch } = read

  return useMemo(() => {
    const retry = (): void => {
      void refetch()
    }
    const none = { product: undefined, forecast: undefined, tombstone: undefined, retry }
    if (status === 'loading') return { ...none, status: 'loading' }
    if (status === 'not-found') return { ...none, status: 'not-found' }
    if (status === 'error') return { ...none, status: 'error' }
    // The same path the foundation hook builds (no validation: a malformed slug is simply a 404).
    const requested = `/weather/${outletSlug}/${contentSlug}`
    if (status === 'tombstone') {
      // A tombstone for a different permalink or channel is not this page's: not-found.
      if (tombstone === undefined || tombstone.channelId !== 'weather' || tombstone.permalink !== requested) {
        return { ...none, status: 'not-found' }
      }
      return { ...none, status: 'tombstone', tombstone }
    }
    if (item === undefined || item.channelId !== 'weather' || item.permalink !== requested) {
      return { ...none, status: 'not-found' }
    }
    if (item.kind === 'weather_product') {
      return isWeatherProductDto(item)
        ? { ...none, status: 'product', product: item }
        : { ...none, status: 'error' }
    }
    if (item.kind === 'forecast') {
      return isForecastDto(item)
        ? { ...none, status: 'forecast', forecast: item }
        : { ...none, status: 'error' }
    }
    return { ...none, status: 'not-found' }
  }, [status, item, tombstone, refetch, outletSlug, contentSlug])
}
