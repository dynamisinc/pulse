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
import { isSlug } from '@/features/channels/contract'
import { WEATHER_ZONE_KINDS, type WeatherZoneDto, type WeatherZoneKind } from '../../contract'
import { withWeatherMock } from '../../mocks'

function toZone(value: unknown): WeatherZoneDto | null {
  if (typeof value !== 'object' || value === null) return null
  const z = value as Record<string, unknown>
  const kind = typeof z.kind === 'string'
    ? WEATHER_ZONE_KINDS.find((k): k is WeatherZoneKind => k === z.kind)
    : undefined
  if (!isSlug(z.slug) || typeof z.name !== 'string' || z.name === '') return null
  if (kind === undefined) return null
  return { slug: z.slug, name: z.name, kind, isDefault: z.isDefault === true }
}

/** The exercise's live zones, in the server's display order, as participant-shaped zones. */
export async function fetchStaffZones(signal?: AbortSignal): Promise<readonly WeatherZoneDto[]> {
  const response = await api.get<unknown>('/weather/zones/staff', withWeatherMock({ signal }))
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
