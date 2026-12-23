/**
 * features/weather/contract/site.ts
 * ---------------------------------------------------------------------------
 * The weather SITE and SUMMARY read shapes (weather-source story 03, #754): the
 * TS twin of `Features/Weather/Read/WeatherSiteDtos.cs`, pinned key-for-key to
 * `siteShapes` in `weatherContract.json` (the C# side is
 * `WeatherSiteContractParityTests`; the TS side is `site.test.ts`).
 *
 *   GET /api/weather/site?zone=     -> WeatherSiteDto     (story 08 consumes)
 *   GET /api/weather/summary?zone=  -> WeatherSummaryDto  (story 10 consumes)
 *
 * Decisions a consumer must honour (see the story's "Rules the client mirrors"):
 *  - `products[].summary.payload` is the weather product projection (D-03-2 /
 *    amended AC-1); `state` is the server's value, `supersededBy` is sticky.
 *  - `nowScenarioTime` is null when the exercise has no known scenario time
 *    (D-03-3); never fall back to the wall clock (COR-053).
 *  - Instants come in two formats (D-03-5): server-stamped ones carry seven
 *    fractional digits and the exercise offset, authored payload ones are as
 *    authored (`...Z`). Compare them as instants, never as strings.
 *
 * Guards fail CLOSED (false): a wrong-shape body is an error, never rendered.
 * Extra keys are tolerated so the contract can grow additively.
 *
 * World: both (types + guards). No React, no MUI.
 */

import {
  isChannelContentSummaryDto,
  isIsoScenarioTime,
  isSlug,
  wireKeys,
} from '@/features/channels/contract'
import type { ChannelContentSummaryDto } from '@/features/channels/contract'
import { isForecastCurrent, isForecastPeriod, isWeatherProductProjection } from './guards'
import type { ForecastCurrent, ForecastPeriod, WeatherProductProjection } from './types'
import {
  WEATHER_LIMITS,
  WEATHER_PRODUCT_STATES,
  WEATHER_SUPERSEDING_ACTIONS,
  isWeatherProductType,
} from './vocabulary'
import type { WeatherProductState, WeatherProductType } from './vocabulary'
import { WEATHER_ZONE_KEYS, isWeatherZoneDto, isWeatherZoneList } from './zones'
import type { WeatherZoneDto } from './zones'

/** The newest superseder of a product (never a retracted one). */
export interface WeatherSupersededByDto {
  readonly permalink: string
  /** `update` | `upgrade` | `cancel`. */
  readonly action: (typeof WEATHER_SUPERSEDING_ACTIONS)[number]
}
export const WEATHER_SUPERSEDED_BY_KEYS = wireKeys<WeatherSupersededByDto>()(['permalink', 'action'])

/** A list row: the foundation summary, payload narrowed to the product projection. */
export type WeatherProductSummary = Omit<ChannelContentSummaryDto, 'payload' | 'channelId' | 'kind'> & {
  readonly channelId: 'weather'
  readonly kind: 'weather_product'
  readonly payload: WeatherProductProjection
}

export interface WeatherSiteProductDto {
  readonly summary: WeatherProductSummary
  /** Server-computed at scenario now; `cancelled` is sticky. */
  readonly state: WeatherProductState
  /** Sticky when set: the product is never in force. */
  readonly supersededBy: WeatherSupersededByDto | null
}
export const WEATHER_SITE_PRODUCT_KEYS = wireKeys<WeatherSiteProductDto>()([
  'summary',
  'state',
  'supersededBy',
])

export interface WeatherSiteForecastDto {
  readonly issuedScenarioTime: string
  readonly periods: readonly ForecastPeriod[]
  readonly discussion: string | null
  readonly uncertaintyNote: string | null
  readonly permalink: string
}
export const WEATHER_SITE_FORECAST_KEYS = wireKeys<WeatherSiteForecastDto>()([
  'issuedScenarioTime',
  'periods',
  'discussion',
  'uncertaintyNote',
  'permalink',
])

export interface WeatherSiteDto {
  readonly zone: WeatherZoneDto
  readonly zones: readonly WeatherZoneDto[]
  /** The server scenario clock; null only when the exercise has no known scenario time (D-03-3). */
  readonly nowScenarioTime: string | null
  readonly conditions: ForecastCurrent | null
  readonly forecast: WeatherSiteForecastDto | null
  readonly products: readonly WeatherSiteProductDto[]
}
export const WEATHER_SITE_KEYS = wireKeys<WeatherSiteDto>()([
  'zone',
  'zones',
  'nowScenarioTime',
  'conditions',
  'forecast',
  'products',
])

export interface WeatherSummaryZoneDto {
  readonly slug: string
  readonly name: string
}
export const WEATHER_SUMMARY_ZONE_KEYS = wireKeys<WeatherSummaryZoneDto>()(['slug', 'name'])

/**
 * The top in-force product, active or pending: most severe, then active before
 * pending, then newest (Tom sign-off 2026-12-22). `headline` is the stored
 * string verbatim (D4-010).
 */
export interface WeatherSummaryTopDto {
  readonly headline: string
  readonly permalink: string
  readonly productType: WeatherProductType
  /**
   * `pending` = in force, effective later (use the site's pending wording).
   * Additive (story 10, #761): the server always sends it; absent reads as active.
   */
  readonly state?: WeatherSummaryTopState
}
export const WEATHER_SUMMARY_TOP_KEYS = wireKeys<WeatherSummaryTopDto>()([
  'headline',
  'permalink',
  'productType',
  'state',
])

/** The states a summary `top` can carry: only in-force products count. */
export type WeatherSummaryTopState = Extract<WeatherProductState, 'active' | 'pending'>

export interface WeatherSummaryDto {
  readonly zone: WeatherSummaryZoneDto
  readonly conditions: ForecastCurrent | null
  /** In-force warnings, active OR pending (the wire name keeps "active"). */
  readonly activeWarningCount: number
  /** In-force products of any type, active OR pending. */
  readonly activeAlertCount: number
  readonly top: WeatherSummaryTopDto | null
}
export const WEATHER_SUMMARY_KEYS = wireKeys<WeatherSummaryDto>()([
  'zone',
  'conditions',
  'activeWarningCount',
  'activeAlertCount',
  'top',
])

/** Every key list `siteShapes` pins, by C# record name (`WeatherZoneDto` lives in `zones.ts`). */
export const WEATHER_SITE_SHAPE_KEYS = {
  WeatherSiteDto: WEATHER_SITE_KEYS,
  WeatherSiteForecastDto: WEATHER_SITE_FORECAST_KEYS,
  WeatherSiteProductDto: WEATHER_SITE_PRODUCT_KEYS,
  WeatherSupersededByDto: WEATHER_SUPERSEDED_BY_KEYS,
  WeatherZoneDto: WEATHER_ZONE_KEYS,
  WeatherSummaryDto: WEATHER_SUMMARY_KEYS,
  WeatherSummaryZoneDto: WEATHER_SUMMARY_ZONE_KEYS,
  WeatherSummaryTopDto: WEATHER_SUMMARY_TOP_KEYS,
} as const

/** The always-present-but-null keys (`siteShapes.$nullable`), as `Record.key`. */
export const WEATHER_SITE_NULLABLE_KEYS = [
  'WeatherSiteDto.nowScenarioTime',
  'WeatherSiteDto.conditions',
  'WeatherSiteDto.forecast',
  'WeatherSiteForecastDto.discussion',
  'WeatherSiteForecastDto.uncertaintyNote',
  'WeatherSiteProductDto.supersededBy',
  'WeatherSummaryDto.conditions',
  'WeatherSummaryDto.top',
] as const

// ---------------------------------------------------------------------------
// Guards
// ---------------------------------------------------------------------------

type Candidate = Record<string, unknown>

function asRecord(value: unknown): Candidate | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Candidate)
    : null
}

function isNonEmptyText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max
}

function isNullableText(value: unknown, max: number): value is string | null {
  return value === null || isNonEmptyText(value, max)
}

/** Exactly `/weather/{outlet}/{content}` (no dot segments, no query). */
function isWeatherPermalink(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const s = value.split('/')
  return s.length === 4 && s[0] === '' && s[1] === 'weather' && isSlug(s[2]) && isSlug(s[3])
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

export function isWeatherSupersededByDto(value: unknown): value is WeatherSupersededByDto {
  const c = asRecord(value)
  return (
    !!c &&
    isWeatherPermalink(c.permalink) &&
    typeof c.action === 'string' &&
    (WEATHER_SUPERSEDING_ACTIONS as readonly string[]).includes(c.action)
  )
}

/** The foundation summary row whose payload is the weather product projection. */
export function isWeatherProductSummary(value: unknown): value is WeatherProductSummary {
  return (
    isChannelContentSummaryDto(value) &&
    value.channelId === 'weather' &&
    value.kind === 'weather_product' &&
    isWeatherProductProjection(value.payload)
  )
}

export function isWeatherSiteProductDto(value: unknown): value is WeatherSiteProductDto {
  const c = asRecord(value)
  return (
    !!c &&
    isWeatherProductSummary(c.summary) &&
    typeof c.state === 'string' &&
    (WEATHER_PRODUCT_STATES as readonly string[]).includes(c.state) &&
    (c.supersededBy === null || isWeatherSupersededByDto(c.supersededBy))
  )
}

export function isWeatherSiteForecastDto(value: unknown): value is WeatherSiteForecastDto {
  const c = asRecord(value)
  return (
    !!c &&
    isIsoScenarioTime(c.issuedScenarioTime) &&
    Array.isArray(c.periods) &&
    c.periods.length >= 1 &&
    c.periods.length <= WEATHER_LIMITS.maxPeriods &&
    c.periods.every(isForecastPeriod) &&
    isNullableText(c.discussion, WEATHER_LIMITS.discussionMaxLength) &&
    isNullableText(c.uncertaintyNote, WEATHER_LIMITS.uncertaintyNoteMaxLength) &&
    isWeatherPermalink(c.permalink)
  )
}

/** `GET /api/weather/site`. The selected zone must be one of `zones`. */
export function isWeatherSiteDto(value: unknown): value is WeatherSiteDto {
  const c = asRecord(value)
  if (
    !c ||
    !isWeatherZoneDto(c.zone) ||
    !isWeatherZoneList(c.zones) ||
    !c.zones.some(z => z.slug === (c.zone as WeatherZoneDto).slug) ||
    !(c.nowScenarioTime === null || isIsoScenarioTime(c.nowScenarioTime)) ||
    !(c.conditions === null || isForecastCurrent(c.conditions)) ||
    !(c.forecast === null || isWeatherSiteForecastDto(c.forecast)) ||
    // The server derives conditions from the forecast: both are null together.
    (c.conditions === null) !== (c.forecast === null)
  ) {
    return false
  }
  return Array.isArray(c.products) && c.products.every(isWeatherSiteProductDto)
}

export function isWeatherSummaryDto(value: unknown): value is WeatherSummaryDto {
  const c = asRecord(value)
  const zone = c ? asRecord(c.zone) : null
  if (
    !c ||
    !zone ||
    !isSlug(zone.slug) ||
    !isNonEmptyText(zone.name, 1000) ||
    !(c.conditions === null || isForecastCurrent(c.conditions)) ||
    !isCount(c.activeWarningCount) ||
    !isCount(c.activeAlertCount) ||
    c.activeWarningCount > c.activeAlertCount
  ) {
    return false
  }
  if (c.top === null) return true
  const top = asRecord(c.top)
  return (
    !!top &&
    isNonEmptyText(top.headline, 10_000) &&
    isWeatherPermalink(top.permalink) &&
    isWeatherProductType(top.productType) &&
    (top.state === undefined || top.state === 'active' || top.state === 'pending')
  )
}
