/**
 * features/weather/mocks/weatherSiteMock.ts
 * ---------------------------------------------------------------------------
 * The mock seam for the three weather reads (weather-source story 03, #754),
 * following `channels/mocks/channelsMock.ts`: requests still go through the
 * shared axios client (`api`); only the transport is swapped, at one
 * env-guarded flip point (`USE_MOCK_WEATHER`, the same `USE_MOCK_DATA` switch).
 * A production build without `VITE_USE_MOCK_DATA` sends real requests.
 *
 *   GET /weather/site?zone=     -> site fixture of that zone (default zone when omitted)
 *   GET /weather/summary?zone=  -> summary fixture of that zone (same rule)
 *   GET /weather/zones          -> the zone list
 *   GET /weather/zones/staff    -> the staff zone list (story 11 editors)
 *
 * An unknown zone, or any other path, answers a BARE 404 (null body), exactly
 * as the live routes do (XC-001: no oracle between "unknown" and "not yours").
 * It never reads or sends an exercise id. Responses are deep copies, so a
 * consumer that mutates one cannot change the shared fixtures.
 *
 * World: both (data only).
 */

import type {
  AxiosAdapter,
  AxiosRequestConfig,
  AxiosResponse,
  InternalAxiosRequestConfig,
} from 'axios'
import { USE_MOCK_DATA } from '@/core/config/mockData'
import {
  WEATHER_SITE_FIXTURES_BY_ZONE,
  WEATHER_SUMMARY_FIXTURES_BY_ZONE,
  WEATHER_ZONE_FIXTURES,
} from '../contract/site.fixtures'

/** The single mock/live flip point for the weather reads. */
export const USE_MOCK_WEATHER = USE_MOCK_DATA

function respond(config: InternalAxiosRequestConfig, status: number, data: unknown): AxiosResponse {
  const body: unknown = structuredClone(data)
  return { data: body, status, statusText: status === 200 ? 'OK' : 'Not Found', headers: {}, config }
}

function zoneParam(config: InternalAxiosRequestConfig, url: URL): string | null {
  const params = config.params as Record<string, unknown> | undefined
  const fromParams = params?.zone
  if (fromParams !== undefined && fromParams !== null) return String(fromParams) || null
  return url.searchParams.get('zone') || null
}

function route(config: InternalAxiosRequestConfig): [number, unknown] {
  if ((config.method ?? 'get').toLowerCase() !== 'get') return [404, null]
  const url = new URL(config.url ?? '', 'http://mock.invalid')
  const path = url.pathname.replace(/\/+$/, '')

  if (path === '/weather/zones') return [200, WEATHER_ZONE_FIXTURES]
  if (path === '/weather/zones/staff') {
    // The staff route: not channel-gated, the zones in the staff shape (id, order, version).
    const zones = WEATHER_ZONE_FIXTURES.map((zone, index) => ({
      ...zone, id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      description: null, sortOrder: index, version: 1,
    }))
    return [200, { zones, canAuthor: zones.length > 0, authoringBlockedReason: null }]
  }

  if (path === '/weather/site' || path === '/weather/summary') {
    const requested = zoneParam(config, url)
    const slug = requested ?? WEATHER_ZONE_FIXTURES.find(z => z.isDefault)?.slug ?? null
    if (slug === null) return [404, null]
    const table = path === '/weather/site' ? WEATHER_SITE_FIXTURES_BY_ZONE : WEATHER_SUMMARY_FIXTURES_BY_ZONE
    const body = Object.hasOwn(table, slug) ? table[slug] : undefined
    return body ? [200, body] : [404, null]
  }

  return [404, null]
}

/** Answers weather reads from the fixtures; a non-2xx rejects like a real axios response. */
export const weatherSiteMockAdapter: AxiosAdapter = config => {
  const [status, data] = route(config)
  const response = respond(config, status, data)
  if (status >= 200 && status < 300) return Promise.resolve(response)
  const error = Object.assign(new Error(`Request failed with status code ${status}`), {
    isAxiosError: true,
    config,
    response,
  })
  return Promise.reject(error)
}

/** The config every weather read passes to `api`: the mock adapter when mocks are on. */
export function withWeatherMock<D = unknown>(
  config?: AxiosRequestConfig<D>,
): AxiosRequestConfig<D> | undefined {
  return USE_MOCK_WEATHER ? { ...config, adapter: weatherSiteMockAdapter } : config
}
