/**
 * features/weather/staff/services/staffZones.ts
 * ---------------------------------------------------------------------------
 * The STAFF zone read for the weather editors (weather story 11): `GET /api/weather/zones/staff`
 * (`WeatherZoneEndpoints.ListStaffAsync`). Unlike the participant `GET /api/weather/zones`, it is
 * open to any assigned staff role and is NOT behind the weather channel switch, so a controller can
 * author before the channel is turned on. Body: `{ zones: [{ id, slug, name, kind, description,
 * sortOrder, isDefault, version }], canAuthor, authoringBlockedReason }`. The editors only need the
 * participant fields, so each zone is narrowed to a `WeatherZoneDto` (no id, version or
 * description ever leaves this file). A body that fails the guard throws. Exercise scope comes from
 * the session (XC-001): nothing here sends an exercise id. Goes through `withWeatherMock()`.
 *
 * World: staff data (no React, no UI).
 */

import { api } from '@/core/services/api'
import { isWeatherZoneDto, type WeatherZoneDto } from '../../contract'
import { withWeatherMock } from '../../mocks'

/** Reuses the participant guard (a non-boolean `isDefault` is rejected); keeps four fields. */
function toZone(value: unknown): WeatherZoneDto | null {
  if (!isWeatherZoneDto(value)) return null
  return { slug: value.slug, name: value.name, kind: value.kind, isDefault: value.isDefault }
}

/** The exercise's live zones, in the server's display order, as participant-shaped zones. */
export async function fetchStaffZones(
  signal?: AbortSignal,
  mockExerciseId?: string,
): Promise<readonly WeatherZoneDto[]> {
  const response = await api.get<unknown>('/weather/zones/staff', withWeatherMock({ signal }, mockExerciseId))
  const body = response.data
  const list = typeof body === 'object' && body !== null
    ? (body as Record<string, unknown>).zones
    : undefined
  if (!Array.isArray(list)) throw new Error('weather staff zones: response failed its shape guard')
  const zones = list.map(toZone)
  if (zones.some(zone => zone === null)) {
    throw new Error('weather staff zones: a zone failed its shape guard')
  }
  return zones.filter((zone): zone is WeatherZoneDto => zone !== null)
}
