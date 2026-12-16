/**
 * features/weather/contract/timeline.ts
 * ---------------------------------------------------------------------------
 * The STAFF weather timeline read shape (weather-source story 05, #756): the TS
 * twin of `Features/Weather/Timeline/WeatherTimelineDtos.cs`, pinned key-for-key
 * by `WeatherTimelineContractParityTests` (C#, which reads the key lists below).
 *
 *   GET /api/weather/timeline?zone=&from=&to=  -> WeatherTimelineDto  (story 12 consumes)
 *
 * (`POST /api/weather/products/{id}/issue-update` answers the foundation's
 * `ChannelContentStaffDto`; its client is story 11's `staff/services/issueUpdate.ts`.)
 *
 * Rules a consumer must honour:
 *  - Items are in scenario-time order (`scenarioTime`: the publish instant once
 *    published or retracted, else the scheduled one); untimed drafts come last.
 *  - `state` and `supersededBy` are the server's (story 03's rules); never
 *    re-derive them. The state is only set for published rows.
 *  - `nowScenarioTime` is null when the exercise has no known scenario time;
 *    never fall back to `nowWallClock` (COR-053). The wall clock is the staff
 *    pair only.
 *  - `flags`: `manual` = published ad hoc, not by its schedule or an inject;
 *    `ahead_of_clock` = published after scenario now (a backward jump), which
 *    the participant site leaves out; `disabled_outlet` = its outlet is
 *    disabled, so the site does not show it and it retires nothing.
 *  - `truncated` is true only past the server cap on forecasts and expired
 *    products (the oldest-created dropped); products not yet expired are never
 *    capped.
 *
 * STAFF world only (it carries status, wall clock and supersession ids). Guards
 * fail CLOSED; extra keys are tolerated so the contract can grow additively.
 * No React, no MUI.
 */

import { CONTENT_STATUSES, isIsoScenarioTime, isSlug, wireKeys } from '@/features/channels/contract'
import type { ContentStatus } from '@/features/channels/contract'
import {
  WEATHER_PRODUCT_STATES,
  WEATHER_SUPERSEDING_ACTIONS,
  isWeatherHazard,
  isWeatherProductAction,
  isWeatherProductType,
} from './vocabulary'
import type {
  WeatherHazard,
  WeatherProductAction,
  WeatherProductState,
  WeatherProductType,
} from './vocabulary'

export const WEATHER_TIMELINE_FLAGS = ['manual', 'ahead_of_clock', 'disabled_outlet'] as const
export type WeatherTimelineFlag = (typeof WEATHER_TIMELINE_FLAGS)[number]

/** The newest published, in-time superseder of a product. */
export interface WeatherTimelineSupersededByDto {
  readonly id: string
  readonly action: (typeof WEATHER_SUPERSEDING_ACTIONS)[number]
}
export const WEATHER_TIMELINE_SUPERSEDED_BY_KEYS = wireKeys<WeatherTimelineSupersededByDto>()(['id', 'action'])

export interface WeatherTimelineItemDto {
  readonly id: string
  readonly kind: 'weather_product' | 'forecast'
  /** Null for a forecast (or a stored payload that does not read). */
  readonly productType: WeatherProductType | null
  readonly hazard: WeatherHazard | null
  readonly action: WeatherProductAction | null
  readonly zones: readonly string[]
  readonly headline: string
  readonly status: ContentStatus
  /** Null only for a draft with neither a publish nor a scheduled instant. */
  readonly scenarioTime: string | null
  /**
   * The state is only set for published rows: null for a forecast and for a draft, scheduled
   * or retracted product (none of them is in force on the site).
   */
  readonly state: WeatherProductState | null
  readonly supersedesContentId: string | null
  readonly supersededBy: WeatherTimelineSupersededByDto | null
  /** Why the last scheduled publish was refused (F05). */
  readonly lastError: string | null
  readonly flags: readonly WeatherTimelineFlag[]
}
export const WEATHER_TIMELINE_ITEM_KEYS = wireKeys<WeatherTimelineItemDto>()([
  'id',
  'kind',
  'productType',
  'hazard',
  'action',
  'zones',
  'headline',
  'status',
  'scenarioTime',
  'state',
  'supersedesContentId',
  'supersededBy',
  'lastError',
  'flags',
])

export interface WeatherTimelineDto {
  readonly nowScenarioTime: string | null
  /** Staff-only wall-clock pair of the same read; never a participant time. */
  readonly nowWallClock: string
  readonly items: readonly WeatherTimelineItemDto[]
  readonly truncated: boolean
}
export const WEATHER_TIMELINE_KEYS = wireKeys<WeatherTimelineDto>()([
  'nowScenarioTime',
  'nowWallClock',
  'items',
  'truncated',
])

/** Every key list, by C# record name (read by `WeatherTimelineContractParityTests`). */
export const WEATHER_TIMELINE_SHAPE_KEYS = {
  WeatherTimelineDto: WEATHER_TIMELINE_KEYS,
  WeatherTimelineItemDto: WEATHER_TIMELINE_ITEM_KEYS,
  WeatherTimelineSupersededByDto: WEATHER_TIMELINE_SUPERSEDED_BY_KEYS,
} as const

// ---------------------------------------------------------------------------
// Guards
// ---------------------------------------------------------------------------

type Candidate = Record<string, unknown>

function asRecord(value: unknown): Candidate | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Candidate)
    : null
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function isId(value: unknown): value is string {
  return typeof value === 'string' && GUID.test(value)
}

function isOneOfList(list: readonly string[], value: unknown): value is string {
  return typeof value === 'string' && list.includes(value)
}

export function isWeatherTimelineSupersededByDto(
  value: unknown,
): value is WeatherTimelineSupersededByDto {
  const c = asRecord(value)
  return !!c && isId(c.id) && isOneOfList(WEATHER_SUPERSEDING_ACTIONS, c.action)
}

export function isWeatherTimelineItemDto(value: unknown): value is WeatherTimelineItemDto {
  const c = asRecord(value)
  if (!c || !isId(c.id) || (c.kind !== 'weather_product' && c.kind !== 'forecast')) return false
  const product = c.kind === 'weather_product'
  return (
    (c.productType === null || (product && isWeatherProductType(c.productType))) &&
    (c.hazard === null || (product && isWeatherHazard(c.hazard))) &&
    (c.action === null || (product && isWeatherProductAction(c.action))) &&
    Array.isArray(c.zones) &&
    c.zones.every(isSlug) &&
    typeof c.headline === 'string' &&
    c.headline.length > 0 &&
    isOneOfList(CONTENT_STATUSES, c.status) &&
    (c.scenarioTime === null || isIsoScenarioTime(c.scenarioTime)) &&
    (c.state === null
      || (product && c.status === 'published' && isOneOfList(WEATHER_PRODUCT_STATES, c.state))) &&
    (c.supersedesContentId === null || isId(c.supersedesContentId)) &&
    (c.supersededBy === null || isWeatherTimelineSupersededByDto(c.supersededBy)) &&
    (c.lastError === null || typeof c.lastError === 'string') &&
    Array.isArray(c.flags) &&
    c.flags.every(flag => isOneOfList(WEATHER_TIMELINE_FLAGS, flag))
  )
}

/** `GET /api/weather/timeline`. */
export function isWeatherTimelineDto(value: unknown): value is WeatherTimelineDto {
  const c = asRecord(value)
  return (
    !!c &&
    (c.nowScenarioTime === null || isIsoScenarioTime(c.nowScenarioTime)) &&
    isIsoScenarioTime(c.nowWallClock) &&
    typeof c.truncated === 'boolean' &&
    Array.isArray(c.items) &&
    c.items.every(isWeatherTimelineItemDto)
  )
}
