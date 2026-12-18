/**
 * features/weather/services/weatherSiteService.ts
 * ---------------------------------------------------------------------------
 * The weather read calls behind `useWeatherSite` / `useWeatherSummary` /
 * `useZones` (weather-source story 03, #754): plain async functions over the
 * shared axios client, each body run through the contract guards. A body that
 * fails its guard THROWS (an error, never rendered, never cast).
 *
 * NOT FOUND is data, not an exception: an unknown zone or a disabled channel is
 * the server's one BARE 404 (an unresolved scope is a 401: an error here) (no body), returned as
 * `{ status: 'not-found' }` so a page renders its not-found state from a
 * status. A 404 that carries a body (an HTML gateway page, JSON) is an outage,
 * so it throws like every other failure and the app's query retry defaults
 * apply.
 *
 * ISOLATION (XC-001): nothing here takes, builds or sends an exercise id; the
 * server resolves scope from the session. Paths are `/weather/site`,
 * `/weather/summary`, `/weather/zones` with an optional `zone` slug only.
 * Every call goes through `withWeatherMock()` (fixtures when mocks are on).
 *
 * World: participant (data only). No React, no MUI, no COBRA.
 */

import { api } from '@/core/services/api'
import { isBareNotFound } from '@/features/channels/data/contentApi'
import {
  isWeatherSiteDto,
  isWeatherSummaryDto,
  isWeatherZoneList,
  type WeatherSiteDto,
  type WeatherSummaryDto,
  type WeatherZoneDto,
} from '../contract'
import { withWeatherMock } from '../mocks'

/** What a weather read resolves to: the guarded body, or the server's bare 404. */
export type WeatherReadResult<T> =
  | { readonly status: 'found'; readonly data: T }
  | { readonly status: 'not-found' }

async function read<T>(
  path: string,
  guard: (value: unknown) => value is T,
  zone: string | undefined,
  signal: AbortSignal | undefined,
): Promise<WeatherReadResult<T>> {
  let body: unknown
  try {
    const params = zone ? { zone } : undefined
    const response = await api.get<unknown>(path, withWeatherMock({ params, signal }))
    body = response.data
  } catch (error) {
    if (isBareNotFound(error)) return { status: 'not-found' }
    throw error
  }
  if (!guard(body)) throw new Error(`weather read ${path}: response failed its shape guard`)
  return { status: 'found', data: body }
}

/** `GET /api/weather/site?zone=` (default zone when `zone` is omitted). */
export function fetchWeatherSite(
  zone?: string,
  signal?: AbortSignal,
): Promise<WeatherReadResult<WeatherSiteDto>> {
  return read('/weather/site', isWeatherSiteDto, zone, signal)
}

/** `GET /api/weather/summary?zone=` (default zone when `zone` is omitted). */
export function fetchWeatherSummary(
  zone?: string,
  signal?: AbortSignal,
): Promise<WeatherReadResult<WeatherSummaryDto>> {
  return read('/weather/summary', isWeatherSummaryDto, zone, signal)
}

/** `GET /api/weather/zones`: the live (not deleted) zones, in order. */
export function fetchWeatherZones(
  signal?: AbortSignal,
): Promise<WeatherReadResult<readonly WeatherZoneDto[]>> {
  return read('/weather/zones', isWeatherZoneList, undefined, signal)
}
