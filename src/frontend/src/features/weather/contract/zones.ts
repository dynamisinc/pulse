/**
 * features/weather/contract/zones.ts
 * ---------------------------------------------------------------------------
 * The participant view of one weather zone (weather-source story 02, #753;
 * mirrored here by story 03's frontend half, #754). The TS twin of
 * `Features/Weather/Zones/WeatherZoneDtos.cs` `WeatherZoneDto`: exactly
 * `{ slug, name, kind, isDefault }`, never an id, order, version or clock
 * (XC-002). `GET /api/weather/zones` returns an array of these; the site read
 * embeds the same shape as `zone` and `zones[]`.
 *
 * World: both (types + guard only). No React, no MUI.
 */

import { isSlug, wireKeys } from '@/features/channels/contract'

/** The closed zone kinds the server accepts. */
export const WEATHER_ZONE_KINDS = ['county', 'city', 'region', 'custom'] as const
export type WeatherZoneKind = (typeof WEATHER_ZONE_KINDS)[number]

export interface WeatherZoneDto {
  readonly slug: string
  readonly name: string
  readonly kind: WeatherZoneKind
  /** The site's initial selection and the widget's zone (exactly one per list). */
  readonly isDefault: boolean
}
export const WEATHER_ZONE_KEYS = wireKeys<WeatherZoneDto>()(['slug', 'name', 'kind', 'isDefault'])

/** Fails closed: a wrong-shape zone is never rendered. Extra keys are tolerated. */
export function isWeatherZoneDto(value: unknown): value is WeatherZoneDto {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const c = value as Record<string, unknown>
  return (
    isSlug(c.slug) &&
    typeof c.name === 'string' &&
    c.name.length > 0 &&
    typeof c.kind === 'string' &&
    (WEATHER_ZONE_KINDS as readonly string[]).includes(c.kind) &&
    typeof c.isDefault === 'boolean'
  )
}

/** A `GET /api/weather/zones` body: an array of zones. */
export function isWeatherZoneList(value: unknown): value is readonly WeatherZoneDto[] {
  return Array.isArray(value) && value.every(isWeatherZoneDto)
}
