import { describe, expect, it } from 'vitest'
import {
  WEATHER_TIMELINE_SHAPE_KEYS,
  isWeatherTimelineDto,
  isWeatherTimelineItemDto,
} from './timeline'
import type { WeatherTimelineDto, WeatherTimelineItemDto } from './timeline'

const clone = <T>(v: T): T => structuredClone(v)

const PRODUCT: WeatherTimelineItemDto = {
  id: '5b0f3c3e-8d0b-4f5e-9a51-2f6d6f1c8a10',
  kind: 'weather_product',
  productType: 'watch',
  hazard: 'tornado',
  action: 'new',
  zones: ['kestrel-county-north', 'kestrel-county-south'],
  headline: 'Tornado Watch for Kestrel County',
  status: 'published',
  scenarioTime: '2026-12-02T08:40:00.0000000-06:00',
  state: 'active',
  supersedesContentId: null,
  supersededBy: { id: '0d1c7a52-3b55-4a4f-8b9c-1e2d3f4a5b6c', action: 'upgrade' },
  lastError: null,
  flags: ['manual'],
}

const FORECAST: WeatherTimelineItemDto = {
  id: '9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d',
  kind: 'forecast',
  productType: null,
  hazard: null,
  action: null,
  zones: ['harbor-point'],
  headline: 'Afternoon forecast',
  status: 'scheduled',
  scenarioTime: '2026-12-02T15:00:00Z',
  state: null,
  supersedesContentId: null,
  supersededBy: null,
  lastError: 'The outlet is disabled.',
  flags: [],
}

const TIMELINE: WeatherTimelineDto = {
  nowScenarioTime: '2026-12-02T09:00:00.0000000-06:00',
  nowWallClock: '2026-12-16T15:04:05.0000000+00:00',
  items: [PRODUCT, FORECAST],
  truncated: false,
}

describe('weather timeline contract (story 05)', () => {
  it('the fixtures carry exactly the pinned keys', () => {
    const keys = WEATHER_TIMELINE_SHAPE_KEYS
    expect(Object.keys(TIMELINE).sort()).toEqual([...keys.WeatherTimelineDto].sort())
    for (const item of TIMELINE.items) {
      expect(Object.keys(item).sort()).toEqual([...keys.WeatherTimelineItemDto].sort())
    }
    expect(Object.keys(PRODUCT.supersededBy ?? {}).sort()).toEqual(
      [...keys.WeatherTimelineSupersededByDto].sort(),
    )
  })

  it('accepts a well-formed timeline, an unknown clock and an untimed draft', () => {
    expect(isWeatherTimelineDto(TIMELINE)).toBe(true)
    expect(isWeatherTimelineDto({ ...TIMELINE, nowScenarioTime: null, items: [] })).toBe(true)
    expect(isWeatherTimelineItemDto({
      ...PRODUCT, status: 'draft', scenarioTime: null, state: null, flags: [],
    })).toBe(true)
    expect(isWeatherTimelineItemDto({ ...PRODUCT, flags: ['ahead_of_clock'] })).toBe(true)
    expect(isWeatherTimelineItemDto({ ...PRODUCT, flags: ['manual', 'disabled_outlet'] })).toBe(true)
  })

  it.each([
    ['an unknown flag', { flags: ['urgent'] }],
    ['an unknown status', { status: 'live' }],
    ['an unknown state', { state: 'superseded' }],
    ['a state on a retracted row', { status: 'retracted', state: 'active' }],
    ['a state on a scheduled row', { status: 'scheduled', state: 'pending' }],
    ['a state on a draft row', { status: 'draft', state: 'active' }],
    ['a non-guid id', { id: 'item-1' }],
    ['a string-ordered time without an offset', { scenarioTime: '2026-12-02T08:40:00' }],
    ['a superseder with action new', { supersededBy: { id: PRODUCT.id, action: 'new' } }],
    ['a bad zone slug', { zones: ['Kestrel County'] }],
    ['a missing flags key', { flags: undefined }],
  ])('rejects an item with %s (fail closed)', (_label, patch) => {
    expect(isWeatherTimelineItemDto({ ...clone(PRODUCT), ...patch })).toBe(false)
  })

  it('rejects product fields on a forecast row', () => {
    expect(isWeatherTimelineItemDto({ ...clone(FORECAST), productType: 'watch' })).toBe(false)
    expect(isWeatherTimelineItemDto({ ...clone(FORECAST), state: 'active' })).toBe(false)
  })

  it.each([
    ['no wall clock', { nowWallClock: null }],
    ['a non-boolean truncated', { truncated: 'no' }],
    ['a bad item', { items: [{ ...PRODUCT, kind: 'article' }] }],
    ['items not an array', { items: {} }],
  ])('rejects a timeline with %s (fail closed)', (_label, patch) => {
    expect(isWeatherTimelineDto({ ...clone(TIMELINE), ...patch })).toBe(false)
  })
})
