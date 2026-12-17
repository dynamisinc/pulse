/**
 * features/weather/staff/zones/zoneAdminService.ts
 * ---------------------------------------------------------------------------
 * The staff zone admin's wire calls (weather-source story 13; story 02's API), through the shared
 * axios client. STAFF data (no React). There is NO exercise id anywhere here: scope comes from the
 * session (XC-001).
 *
 *   GET    /weather/zones/staff         -> { zones: WeatherZoneStaffDto[], canAuthor, ... }
 *   POST   /weather/zones               -> 201 WeatherZoneStaffDto (controller only)
 *   PUT    /weather/zones/{id}          -> 200 WeatherZoneStaffDto (controller only; `version` required)
 *   DELETE /weather/zones/{id}?version= -> 204 (controller only)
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
  type WeatherZoneWrite,
} from './zoneAdminTypes'

export type ZoneAdminErrorKind = 'conflict' | 'invalid' | 'not-found' | 'forbidden' | 'failed'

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
  invalid: 'The server refused these zone details.',
  'not-found': 'This zone no longer exists.',
  forbidden: 'Only a controller can change weather zones.',
  failed: 'The zones could not be saved. Try again.',
}

function toError(error: unknown): ZoneAdminError {
  if (error instanceof ZoneAdminError) return error
  if (!isAxiosError(error) || !error.response) return new ZoneAdminError('failed', FALLBACK.failed)
  const { status, data } = error.response
  const body = typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {}
  const detail = typeof body.detail === 'string' && body.detail !== '' ? body.detail : null
  if (status === 409) {
    return new ZoneAdminError('conflict', detail ?? FALLBACK.conflict, isWeatherZoneStaff(body.item) ? body.item : null)
  }
  if (status === 400) return new ZoneAdminError('invalid', detail ?? FALLBACK.invalid)
  if (status === 404) return new ZoneAdminError('not-found', detail ?? FALLBACK['not-found'])
  if (status === 401 || status === 403) return new ZoneAdminError('forbidden', FALLBACK.forbidden)
  return new ZoneAdminError('failed', FALLBACK.failed)
}

export async function fetchZoneAdminList(signal?: AbortSignal): Promise<WeatherZoneStaffList> {
  const response = await api.get<unknown>('/weather/zones/staff', withWeatherMock({ signal }))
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

export function createZone(body: WeatherZoneWrite): Promise<WeatherZoneStaff | null> {
  return guarded(() => api.post<unknown>('/weather/zones', body, withWeatherMock()))
}

export function updateZone(id: string, body: WeatherZoneWrite): Promise<WeatherZoneStaff | null> {
  return guarded(() => api.put<unknown>(`/weather/zones/${encodeURIComponent(id)}`, body, withWeatherMock()))
}

export async function deleteZone(id: string, version: number): Promise<void> {
  await guarded(() =>
    api.delete<unknown>(`/weather/zones/${encodeURIComponent(id)}`, withWeatherMock({ params: { version } })),
  )
}
