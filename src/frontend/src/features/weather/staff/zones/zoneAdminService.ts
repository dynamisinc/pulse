/**
 * features/weather/staff/zones/zoneAdminService.ts
 * ---------------------------------------------------------------------------
 * The staff zone admin's wire calls (weather-source story 13; story 02's API), through the shared
 * axios client. STAFF data (no React). There is NO exercise id anywhere here: scope comes from the
 * session (XC-001).
 *
 *   GET    /weather/zones/staff         -> { zones: WeatherZoneStaffDto[], canAuthor, ... }
 *   POST   /weather/zones               -> 201 WeatherZoneStaffDto (ChannelContentRoleFilter)
 *   PUT    /weather/zones/{id}          -> 200 WeatherZoneStaffDto (ChannelContentRoleFilter; `version`)
 *   DELETE /weather/zones/{id}?version= -> 204 (ChannelContentRoleFilter)
 *
 * There is no reorder or set-default route: both are a PUT that carries `sortOrder` / `isDefault`.
 * Every failure becomes a `ZoneAdminError` with a readable message (the server's ProblemDetails
 * `detail`) and, on a 409, the zone's current state.
 */

import { isAxiosError } from 'axios'
import { api } from '@/core/services/api'
import { withWeatherMock } from '../../mocks'
import {
  isWeatherZoneStaff,
  type WeatherZoneStaff,
  type WeatherZoneStaffList,
  type ZoneUser,
  type WeatherZoneWrite,
} from './zoneAdminTypes'

/**
 * `conflict` is a stale version (the 409 that carries the zone's current state: reload).
 * `refused` is any other 409 (a taken slug, or the delete guard's "products are in force in this
 * zone"): its `detail` is shown as it is and a reload would not help.
 */
export type ZoneAdminErrorKind =
  'conflict' | 'refused' | 'invalid' | 'not-found' | 'forbidden' | 'failed'

export class ZoneAdminError extends Error {
  readonly kind: ZoneAdminErrorKind
  readonly current: WeatherZoneStaff | null

  constructor(kind: ZoneAdminErrorKind, message: string, current: WeatherZoneStaff | null = null) {
    super(message)
    this.name = 'ZoneAdminError'
    this.kind = kind
    this.current = current
  }
}

const FALLBACK: Record<ZoneAdminErrorKind, string> = {
  conflict: 'Someone else changed this zone. Reload to see the latest.',
  refused: 'The server refused this change.',
  invalid: 'The server refused these zone details.',
  'not-found': 'This zone no longer exists.',
  forbidden: 'Only controllers can change weather zones once the exercise is staged.',
  failed: 'The zones could not be saved. Try again.',
}

function toError(error: unknown): ZoneAdminError {
  if (error instanceof ZoneAdminError) return error
  if (!isAxiosError(error) || !error.response) return new ZoneAdminError('failed', FALLBACK.failed)
  const { status, data } = error.response
  const body = typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {}
  const detail = typeof body.detail === 'string' && body.detail !== '' ? body.detail : null
  if (status === 409) {
    // The delete guard's refusal carries the zone as `item` TOO, so `inForceCount` (only ever on
    // that refusal, `WeatherZoneEndpoints.InForceCountExtension`) is what tells the two apart.
    if (typeof body.inForceCount === 'number') {
      return new ZoneAdminError('refused', detail ?? FALLBACK.refused)
    }
    if (isWeatherZoneStaff(body.item)) {
      return new ZoneAdminError('conflict', detail ?? FALLBACK.conflict, body.item)
    }
    return new ZoneAdminError('refused', detail ?? FALLBACK.refused)
  }
  if (status === 400) return new ZoneAdminError('invalid', detail ?? FALLBACK.invalid)
  if (status === 404) return new ZoneAdminError('not-found', detail ?? FALLBACK['not-found'])
  if (status === 401 || status === 403) return new ZoneAdminError('forbidden', FALLBACK.forbidden)
  return new ZoneAdminError('failed', FALLBACK.failed)
}

export async function fetchZoneAdminList(
  signal?: AbortSignal,
  mockExerciseId?: string,
): Promise<WeatherZoneStaffList> {
  const response = await api.get<unknown>(
    '/weather/zones/staff',
    withWeatherMock({ signal }, mockExerciseId),
  )
  const body = response.data
  const record = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {}
  const list = record.zones
  if (!Array.isArray(list) || !list.every(isWeatherZoneStaff)) {
    throw new Error('weather zone admin: response failed its shape guard')
  }
  return { zones: list, canAuthor: record.canAuthor === true }
}

async function guarded(call: () => Promise<unknown>): Promise<WeatherZoneStaff | null> {
  try {
    const response = await call()
    const data = (response as { data?: unknown }).data
    return isWeatherZoneStaff(data) ? data : null
  } catch (error) {
    throw toError(error)
  }
}

export function createZone(
  body: WeatherZoneWrite,
  mockExerciseId?: string,
): Promise<WeatherZoneStaff | null> {
  return guarded(() => api.post<unknown>('/weather/zones', body, withWeatherMock({}, mockExerciseId)))
}

export function updateZone(
  id: string,
  body: WeatherZoneWrite,
  mockExerciseId?: string,
): Promise<WeatherZoneStaff | null> {
  const url = `/weather/zones/${encodeURIComponent(id)}`
  return guarded(() => api.put<unknown>(url, body, withWeatherMock({}, mockExerciseId)))
}

export async function deleteZone(
  id: string,
  version: number,
  mockExerciseId?: string,
): Promise<void> {
  const url = `/weather/zones/${encodeURIComponent(id)}`
  const config = withWeatherMock({ params: { version } }, mockExerciseId)
  await guarded(() => api.delete<unknown>(url, config))
}

/** What still uses a zone (`GET /weather/zones/{id}/usage`, the delete guard's own rule). */
export interface ZoneUsageRead {
  readonly count: number
  readonly items: readonly ZoneUser[]
  readonly truncated: boolean
}

const USAGE_STATUSES = ['draft', 'scheduled', 'published']

/**
 * The products that still use a zone, by EXACTLY the rule the server's delete guard applies, so the
 * dialog and the 409 cannot disagree. Throws when the read fails or its body fails the guard: the
 * delete dialog fails CLOSED on anything but a clean answer.
 */
export async function fetchZoneUsage(
  zoneId: string,
  signal?: AbortSignal,
  mockExerciseId?: string,
): Promise<ZoneUsageRead> {
  const response = await api.get<unknown>(
    `/weather/zones/${encodeURIComponent(zoneId)}/usage`,
    withWeatherMock({ signal }, mockExerciseId),
  )
  const body = response.data
  const c = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : null
  const list = c?.items
  // `count` is the server's total, so it can exceed the listed items but never be fewer.
  const valid = c !== null && Array.isArray(list) &&
    Number.isInteger(c.count) && (c.count as number) >= 0 && (c.count as number) >= list.length &&
    list.every(entry => {
      const e = typeof entry === 'object' && entry !== null
        ? (entry as Record<string, unknown>)
        : null
      return e !== null && typeof e.headline === 'string' &&
        typeof e.status === 'string' && USAGE_STATUSES.includes(e.status) &&
        (e.expiresScenarioTime === undefined || e.expiresScenarioTime === null ||
          typeof e.expiresScenarioTime === 'string')
    }) &&
    (c.truncated === undefined || typeof c.truncated === 'boolean')
  if (!valid) throw new Error('weather zone usage: response failed its shape guard')
  return {
    count: c.count as number,
    items: (list as { headline: string; status: ZoneUser['status'] }[])
      .map(entry => ({ headline: entry.headline, status: entry.status })),
    truncated: c.truncated === true,
  }
}
