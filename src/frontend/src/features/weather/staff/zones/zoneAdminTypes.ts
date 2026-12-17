/**
 * features/weather/staff/zones/zoneAdminTypes.ts
 * ---------------------------------------------------------------------------
 * Types, limits, guards and pure helpers for the staff zone admin (weather-source story 13,
 * WX-004).
 * The TS twin of `Features/Weather/Zones/WeatherZoneDtos.cs` `WeatherZoneStaffDto` and
 * `WeatherZoneWriteRequest`. STAFF world data (no React, no UI).
 *
 * The staff shape is NEVER the participant `WeatherZoneDto`: it carries the id, order and version a
 * write needs.
 */

import { isSlug } from '@/features/channels/contract'
import { WEATHER_ZONE_KINDS, type WeatherZoneKind } from '../../contract'
import type { WeatherTimelineItemDto } from '../../contract/timeline'

/** Server limits (`WeatherZone.MaxNameLength` etc.). */
export const ZONE_LIMITS = { slugMax: 80, nameMax: 120, descriptionMax: 500 } as const

export const ZONE_KIND_LABELS: Readonly<Record<WeatherZoneKind, string>> = {
  county: 'County',
  city: 'City',
  region: 'Region',
  custom: 'Custom',
}

export interface WeatherZoneStaff {
  readonly id: string
  readonly slug: string
  readonly name: string
  readonly kind: WeatherZoneKind
  readonly description: string | null
  readonly sortOrder: number
  readonly isDefault: boolean
  readonly version: number
}

export interface WeatherZoneStaffList {
  readonly zones: readonly WeatherZoneStaff[]
  readonly canAuthor: boolean
}

/** The body of a create or an edit (`WeatherZoneWriteRequest`). */
export interface WeatherZoneWrite {
  readonly slug: string
  readonly name: string
  readonly kind: WeatherZoneKind
  readonly description: string | null
  readonly sortOrder?: number
  readonly isDefault?: boolean
  /** Required on an edit. */
  readonly version?: number
}

export function isWeatherZoneStaff(value: unknown): value is WeatherZoneStaff {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const c = value as Record<string, unknown>
  return (
    typeof c.id === 'string' && c.id.length > 0 &&
    isSlug(c.slug) &&
    typeof c.name === 'string' && c.name.length > 0 &&
    typeof c.kind === 'string' && (WEATHER_ZONE_KINDS as readonly string[]).includes(c.kind) &&
    (c.description === null || c.description === undefined || typeof c.description === 'string') &&
    typeof c.sortOrder === 'number' &&
    typeof c.isDefault === 'boolean' &&
    typeof c.version === 'number'
  )
}

/** A slug derived from a name: `a-z0-9-`, no leading, trailing or doubled hyphen, at most 80. */
export function deriveZoneSlug(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, ZONE_LIMITS.slugMax)
    .replace(/-+$/g, '')
}

export interface ZoneFormValues {
  readonly name: string
  readonly kind: WeatherZoneKind | ''
  readonly description: string
  readonly slug: string
}

export type ZoneFormProblems = Partial<Record<keyof ZoneFormValues, string>>

/** Client validation mirroring `WeatherZoneWriteValidator`; the server stays the authority. */
export function validateZoneForm(values: ZoneFormValues, creating: boolean): ZoneFormProblems {
  const problems: { -readonly [K in keyof ZoneFormValues]?: string } = {}
  const name = values.name.trim()
  if (name === '') problems.name = 'Enter a name.'
  else if (name.length > ZONE_LIMITS.nameMax) {
    problems.name = `Keep the name to ${ZONE_LIMITS.nameMax} characters or fewer.`
  }
  if (values.kind === '') problems.kind = 'Choose a kind.'
  if (values.description.trim().length > ZONE_LIMITS.descriptionMax) {
    problems.description = `Keep the description to ${ZONE_LIMITS.descriptionMax} characters or fewer.`
  }
  if (creating && !isSlug(values.slug.trim())) {
    problems.slug = 'Use 1 to 80 lowercase letters, numbers and hyphens.'
  }
  return problems
}

/** The order after moving `index` by `delta` (-1 up, +1 down); the same list at an end. */
export function moved<T>(list: readonly T[], index: number, delta: -1 | 1): readonly T[] {
  const target = index + delta
  if (index < 0 || index >= list.length || target < 0 || target >= list.length) return list
  const next = [...list]
  const [item] = next.splice(index, 1)
  if (item === undefined) return list
  next.splice(target, 0, item)
  return next
}

/**
 * The published products still in force from a zone's timeline: published, `active` or `pending`,
 * not superseded, not a cancel. The server's delete guard (CR-001) applies the same rule; the
 * client reads it first so the dialog can say which products block the delete.
 */
export function inForceProducts(
  items: readonly WeatherTimelineItemDto[],
): readonly WeatherTimelineItemDto[] {
  return items.filter(item =>
    item.kind === 'weather_product' &&
    item.status === 'published' &&
    (item.state === 'active' || item.state === 'pending') &&
    item.supersededBy === null &&
    item.action !== 'cancel')
}
