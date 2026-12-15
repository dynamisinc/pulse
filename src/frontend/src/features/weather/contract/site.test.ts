import { describe, expect, it } from 'vitest'
import contract from './weatherContract.json'
import {
  WEATHER_SITE_NULLABLE_KEYS,
  WEATHER_SITE_SHAPE_KEYS,
  isWeatherSiteDto,
  isWeatherSiteProductDto,
  isWeatherSummaryDto,
  isWeatherSupersededByDto,
} from './site'
import {
  WEATHER_SITE_CANCELLED_PRODUCT,
  WEATHER_SITE_CANCEL_NOTICE_PRODUCT,
  WEATHER_SITE_EMPTY_ZONE_FIXTURE,
  WEATHER_SITE_EXPIRED_PRODUCT,
  WEATHER_SITE_FIXTURE,
  WEATHER_SITE_NO_CLOCK_FIXTURE,
  WEATHER_SITE_PENDING_PRODUCT,
  WEATHER_SITE_SUPERSEDED_PRODUCT,
  WEATHER_SUMMARY_FIXTURE,
  WEATHER_SUMMARY_QUIET_FIXTURE,
  WEATHER_ZONE_FIXTURES,
} from './site.fixtures'
import { isWeatherZoneDto, isWeatherZoneList } from './zones'

const clone = <T>(v: T): T => structuredClone(v)

describe('site/summary contract parity (story 03, siteShapes)', () => {
  const golden = contract.siteShapes as unknown as Record<string, readonly string[]>
  const names = Object.keys(golden).filter(k => !k.startsWith('$'))

  it('pins every record the golden file names, and only those', () => {
    expect(Object.keys(WEATHER_SITE_SHAPE_KEYS).sort()).toEqual([...names].sort())
  })

  it.each(names)('%s key set equals the golden key set', name => {
    const ts: readonly string[] = WEATHER_SITE_SHAPE_KEYS[name as keyof typeof WEATHER_SITE_SHAPE_KEYS]
    expect([...ts].sort()).toEqual([...(golden[name] ?? [])].sort())
  })

  it('the nullable keys equal siteShapes.$nullable, and each names a real key', () => {
    expect([...WEATHER_SITE_NULLABLE_KEYS].sort()).toEqual([...contract.siteShapes.$nullable].sort())
    for (const entry of WEATHER_SITE_NULLABLE_KEYS) {
      const [record, key] = entry.split('.')
      const keys: readonly string[] =
        WEATHER_SITE_SHAPE_KEYS[record as keyof typeof WEATHER_SITE_SHAPE_KEYS]
      expect(keys).toContain(key)
    }
  })

  it('the fixtures carry exactly the golden keys at every wire level', () => {
    const site = WEATHER_SITE_FIXTURE
    const keysOf = (o: object) => Object.keys(o).sort()
    const first = site.products[0] ?? {}
    expect(keysOf(site)).toEqual([...(golden.WeatherSiteDto ?? [])].sort())
    expect(keysOf(site.zone)).toEqual([...(golden.WeatherZoneDto ?? [])].sort())
    expect(site.forecast && keysOf(site.forecast)).toEqual([...(golden.WeatherSiteForecastDto ?? [])].sort())
    expect(keysOf(first)).toEqual([...(golden.WeatherSiteProductDto ?? [])].sort())
    expect(keysOf(WEATHER_SITE_SUPERSEDED_PRODUCT.supersededBy ?? {})).toEqual(
      [...(golden.WeatherSupersededByDto ?? [])].sort(),
    )
    expect(keysOf(WEATHER_SUMMARY_FIXTURE)).toEqual([...(golden.WeatherSummaryDto ?? [])].sort())
    expect(keysOf(WEATHER_SUMMARY_FIXTURE.zone)).toEqual([...(golden.WeatherSummaryZoneDto ?? [])].sort())
    expect(WEATHER_SUMMARY_FIXTURE.top && keysOf(WEATHER_SUMMARY_FIXTURE.top)).toEqual(
      [...(golden.WeatherSummaryTopDto ?? [])].sort(),
    )
  })

  it('no fixture carries a staff-only key (XC-002)', () => {
    const text = JSON.stringify([WEATHER_SITE_FIXTURE, WEATHER_SUMMARY_FIXTURE])
    for (const key of contract.participantExcludedKeys) expect(text).not.toContain(`"${key}"`)
  })
})

describe('site fixtures pass the guards', () => {
  it('every site, summary and zone fixture is accepted', () => {
    for (const site of [WEATHER_SITE_FIXTURE, WEATHER_SITE_EMPTY_ZONE_FIXTURE, WEATHER_SITE_NO_CLOCK_FIXTURE]) {
      expect(isWeatherSiteDto(site)).toBe(true)
    }
    expect(isWeatherSummaryDto(WEATHER_SUMMARY_FIXTURE)).toBe(true)
    expect(isWeatherSummaryDto(WEATHER_SUMMARY_QUIET_FIXTURE)).toBe(true)
    expect(isWeatherZoneList(WEATHER_ZONE_FIXTURES)).toBe(true)
  })

  it('covers every product case the client renders', () => {
    const rows = WEATHER_SITE_FIXTURE.products
    const types = rows.map(p => `${p.summary.payload.productType}:${p.state}`)
    expect(types).toContain('warning:active')
    expect(types).toContain('watch:active')
    expect(types).toContain('advisory:active')
    expect(WEATHER_SITE_PENDING_PRODUCT.state).toBe('pending')
    expect(WEATHER_SITE_EXPIRED_PRODUCT.state).toBe('expired')
    expect(WEATHER_SITE_CANCELLED_PRODUCT).toMatchObject({
      state: 'cancelled',
      supersededBy: { permalink: WEATHER_SITE_CANCEL_NOTICE_PRODUCT.summary.permalink, action: 'cancel' },
    })
    expect(WEATHER_SITE_CANCEL_NOTICE_PRODUCT.summary.payload.action).toBe('cancel')
    expect(WEATHER_SITE_SUPERSEDED_PRODUCT.supersededBy?.action).toBe('upgrade')
    expect(WEATHER_SITE_EMPTY_ZONE_FIXTURE.products).toEqual([])
    expect(WEATHER_SITE_FIXTURE.forecast?.uncertaintyNote).not.toBeNull()
    expect(WEATHER_SITE_FIXTURE.forecast?.discussion).not.toBeNull()
    expect(WEATHER_SUMMARY_FIXTURE.top).not.toBeNull()
    expect(WEATHER_SUMMARY_QUIET_FIXTURE.top).toBeNull()
    expect(WEATHER_SITE_NO_CLOCK_FIXTURE.nowScenarioTime).toBeNull()
  })

  it('uses both instant formats (D-03-5)', () => {
    expect(WEATHER_SITE_FIXTURE.nowScenarioTime).toMatch(/\.\d{7}-06:00$/)
    expect(WEATHER_SITE_FIXTURE.products[0]?.summary.payload.effectiveScenarioTime).toMatch(/Z$/)
  })
})

describe('site guards fail closed', () => {
  it('rejects a non-object, a missing key and a wrong-typed value', () => {
    expect(isWeatherSiteDto(null)).toBe(false)
    expect(isWeatherSiteDto([])).toBe(false)
    const noProducts: Record<string, unknown> = clone(WEATHER_SITE_FIXTURE) as never
    delete noProducts.products
    expect(isWeatherSiteDto(noProducts)).toBe(false)
    expect(isWeatherSiteDto({ ...clone(WEATHER_SITE_FIXTURE), nowScenarioTime: 'yesterday' })).toBe(false)
    expect(isWeatherSiteDto({ ...clone(WEATHER_SITE_FIXTURE), nowScenarioTime: undefined })).toBe(false)
  })

  it('rejects a selected zone that is not in zones, and an unknown zone kind', () => {
    expect(
      isWeatherSiteDto({ ...clone(WEATHER_SITE_FIXTURE), zone: WEATHER_ZONE_FIXTURES[1], zones: [WEATHER_ZONE_FIXTURES[0]] }),
    ).toBe(false)
    expect(isWeatherZoneDto({ ...WEATHER_ZONE_FIXTURES[0], kind: 'galaxy' })).toBe(false)
  })

  it('rejects a bad product row: state, supersededBy, payload, channel', () => {
    const row = clone(WEATHER_SITE_SUPERSEDED_PRODUCT)
    expect(isWeatherSiteProductDto(row)).toBe(true)
    expect(isWeatherSiteProductDto({ ...row, state: 'live' })).toBe(false)
    expect(isWeatherSiteProductDto({ ...row, supersededBy: { permalink: '/x', action: 'upgrade' } })).toBe(false)
    expect(isWeatherSupersededByDto({ permalink: '/weather/weather-desk/a', action: 'new' })).toBe(false)
    expect(isWeatherSiteProductDto({ ...row, summary: { ...row.summary, payload: {} } })).toBe(false)
    expect(isWeatherSiteProductDto({ ...row, summary: { ...row.summary, channelId: 'news' } })).toBe(false)
    expect(isWeatherSiteProductDto({ ...row, supersededBy: undefined })).toBe(false)
  })

  it('rejects a summary with an invalid count, top or type', () => {
    const s = clone(WEATHER_SUMMARY_FIXTURE)
    expect(isWeatherSummaryDto({ ...s, activeAlertCount: -1 })).toBe(false)
    expect(isWeatherSummaryDto({ ...s, activeWarningCount: 5 })).toBe(false)
    expect(isWeatherSummaryDto({ ...s, top: { ...s.top, productType: 'emergency' } })).toBe(false)
    expect(isWeatherSummaryDto({ ...s, top: undefined })).toBe(false)
    expect(isWeatherSummaryDto({ ...s, zone: { slug: 'Bad Slug', name: 'x' } })).toBe(false)
  })
})
