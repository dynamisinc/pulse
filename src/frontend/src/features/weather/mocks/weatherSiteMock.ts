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
 *   POST/PUT/DELETE /weather/zones[/id] -> the stateful zone store (story 13 admin)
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
import {
  MOCK_SCOPE,
  participantZones,
  staffZoneList,
  writeZone,
  zoneTimeline,
  zoneUsage,
} from './weatherZoneStore'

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
  const method = (config.method ?? 'get').toLowerCase()
  const url = new URL(config.url ?? '', 'http://mock.invalid')
  const path = url.pathname.replace(/\/+$/, '')
  const scope = String(config.headers?.get?.('X-Mock-Exercise') ?? MOCK_SCOPE)

  // The zone API (stories 02 and 13) is stateful, so the admin's writes show in every read.
  if (method !== 'get') {
    if (path === '/weather/zones' && method === 'post') return writeZone('post', null, config.data, null, scope)
    const match = /^\/weather\/zones\/([^/]+)$/.exec(path)
    if (match?.[1] && (method === 'put' || method === 'delete')) {
      const params = config.params as Record<string, unknown> | undefined
      const version = params?.version ?? url.searchParams.get('version')
      return writeZone(
        method,
        decodeURIComponent(match[1]),
        config.data,
        version === undefined || version === null ? null : String(version),
        scope,
      )
    }
    return [404, null]
  }

  if (path === '/weather/zones') return [200, participantZones(scope)]
  if (path === '/weather/zones/staff') return staffZoneList(scope)
  const usage = /^\/weather\/zones\/([^/]+)\/usage$/.exec(path)
  if (usage?.[1]) return zoneUsage(decodeURIComponent(usage[1]), scope)
  if (path === '/weather/timeline') return zoneTimeline(zoneParam(config, url) ?? '', scope)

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
  mockExerciseId?: string,
): AxiosRequestConfig<D> | undefined {
  if (!USE_MOCK_WEATHER) return config
  // `X-Mock-Exercise` scopes the mock zone store. The mock adapter answers, so it never
  // reaches a network.
  const headers = mockExerciseId === undefined
    ? config?.headers
    : { ...config?.headers, 'X-Mock-Exercise': mockExerciseId }
  return { ...config, ...(headers ? { headers } : {}), adapter: weatherSiteMockAdapter }
}
