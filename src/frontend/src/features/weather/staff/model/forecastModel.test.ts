/**
 * Weather story 11, AC "Forecast editor": client validation matches story 01's forecast rules
 * (parity table against `isForecastPayload`), the write shape is the contract's key list, a period
 * is a single temperature or a high / low pair, and cloning a published forecast builds a form.
 */
import { describe, expect, it } from 'vitest'
import type { JsonObject } from '@/features/channels/contract'
import {
  FORECAST_CURRENT_KEYS,
  FORECAST_PAYLOAD_KEYS,
  FORECAST_PERIOD_KEYS,
  WEATHER_CONDITION_CODES,
  WEATHER_FORECAST_FIXTURES,
  WEATHER_LIMITS,
  isForecastPayload,
} from '@/features/weather/contract'
import {
  formFromSite,
  forecastReadiness,
  readForecastForm,
  validateForecast,
  writeForecastPayload,
  type ForecastDraftSubject,
} from './forecastModel'

const TZ = 'America/Chicago'

const FIXTURE = WEATHER_FORECAST_FIXTURES[0] ?? (() => { throw new Error('no forecast fixture') })()

const period = (over: Record<string, unknown> = {}) => ({
  label: 'Tonight', tempF: 41, hiF: null, loF: null, condition: 'Cloudy', conditionCode: 'cloudy',
  precipPct: 20, windText: 'SW 10 mph', detail: 'Cloudy with a light breeze.', ...over,
})

function basePayload(over: Record<string, unknown> = {}): JsonObject {
  return {
    zoneSlug: 'kestrel-county-north',
    current: {
      tempF: 58, condition: 'Partly Cloudy', conditionCode: 'partly_cloudy', windMph: 12,
      windDir: 'SW', humidityPct: 61, observedScenarioTime: '2026-12-02T14:00:00.000Z',
    },
    periods: [period()],
    discussion: 'A front arrives.',
    uncertaintyNote: null,
    ...over,
  } as JsonObject
}

const subject = (
  payload: JsonObject,
  extra: Partial<ForecastDraftSubject> = {},
): ForecastDraftSubject =>
  ({ headline: 'Forecast', outletId: 'o', heroMediaId: null, media: [], payload, ...extra })

describe('forecast lengths in the server\'s units (review L-2, L-5)', () => {
  const emoji = '\u{1F32A}'
  it('a text field counts UTF-16 units: the detail limit in emoji is half', () => {
    const max = WEATHER_LIMITS.periodDetailMaxLength
    const at = (n: number) => validateForecast(subject(basePayload({
      periods: [{ ...period(), detail: emoji.repeat(n) }],
    }))).some(p => p.field === 'periods.0.detail')
    expect(at(max / 2)).toBe(false)
    expect(at(max / 2 + 1)).toBe(true)
  })

  it('the headline also has to fit 300 UTF-16 units', () => {
    const long = validateForecast(subject(basePayload(), { headline: emoji.repeat(151) }))
    expect(long.some(p => p.field === 'headline')).toBe(true)
    const ok = validateForecast(subject(basePayload(), { headline: emoji.repeat(150) }))
    expect(ok.some(p => p.field === 'headline')).toBe(false)
  })
})

const SHARED = /^(zone|current\..+|periods.*|discussion|uncertaintyNote)$/
const shared = (payload: JsonObject) =>
  validateForecast(subject(payload)).filter(problem => SHARED.test(problem.field))
const withCurrent = (over: Record<string, unknown>) =>
  basePayload({ current: { ...(basePayload().current as object), ...over } })

const CASES: ReadonlyArray<readonly [string, JsonObject]> = [
  ['a complete forecast', basePayload()],
  ['a high and low pair', basePayload({ periods: [period({ tempF: null, hiF: 50, loF: 38 })] })],
  ['a high below the low', basePayload({ periods: [period({ tempF: null, hiF: 30, loF: 38 })] })],
  ['a lone high', basePayload({ periods: [period({ tempF: null, hiF: 50, loF: null })] })],
  ['a single and a pair together', basePayload({ periods: [period({ hiF: 50, loF: 38 })] })],
  ['no temperature at all', basePayload({ periods: [period({ tempF: null })] })],
  ['no periods', basePayload({ periods: [] })],
  ['fourteen periods', basePayload({ periods: Array.from({ length: 14 }, () => period()) })],
  ['fifteen periods', basePayload({ periods: Array.from({ length: 15 }, () => period()) })],
  ['a temperature of exactly -80', withCurrent({ tempF: -80 })],
  ['a temperature of -81', withCurrent({ tempF: -81 })],
  ['a temperature of 140', withCurrent({ tempF: 140 })],
  ['a temperature of 141', withCurrent({ tempF: 141 })],
  ['a fractional temperature', withCurrent({ tempF: 58.5 })],
  ['a missing temperature', withCurrent({ tempF: null })],
  ['wind of 250', withCurrent({ windMph: 250 })],
  ['wind of 251', withCurrent({ windMph: 251 })],
  ['humidity of 100', withCurrent({ humidityPct: 100 })],
  ['humidity of 101', withCurrent({ humidityPct: 101 })],
  ['a wind direction over 16', withCurrent({ windDir: 'x'.repeat(17) })],
  ['an unknown condition code', withCurrent({ conditionCode: 'tornado' })],
  ['no observed time', withCurrent({ observedScenarioTime: '' })],
  ['precipitation of 101', basePayload({ periods: [period({ precipPct: 101 })] })],
  ['an unknown period code', basePayload({ periods: [period({ conditionCode: 'hail' })] })],
  ['a period label of exactly 100', basePayload({ periods: [period({ label: 'l'.repeat(100) })] })],
  ['a period label of 101', basePayload({ periods: [period({ label: 'l'.repeat(101) })] })],
  ['a period detail over 1000', basePayload({ periods: [period({ detail: 'd'.repeat(1001) })] })],
  ['a discussion of exactly 4000', basePayload({ discussion: 'd'.repeat(4000) })],
  ['a discussion over 4000', basePayload({ discussion: 'd'.repeat(4001) })],
  ['an uncertainty note of 1000', basePayload({ uncertaintyNote: 'u'.repeat(1000) })],
  ['an uncertainty note over 1000', basePayload({ uncertaintyNote: 'u'.repeat(1001) })],
  ['no zone', basePayload({ zoneSlug: '' })],
  ['a zone that is not a slug', basePayload({ zoneSlug: 'Bad Zone' })],
]

describe('validateForecast agrees with the story 01 contract guard', () => {
  it.each(CASES)('%s', (_name, payload) => {
    expect(shared(payload).length === 0).toBe(isForecastPayload(payload))
  })

  it('covers both verdicts', () => {
    const verdicts = CASES.map(([, payload]) => isForecastPayload(payload))
    expect(verdicts).toContain(true)
    expect(verdicts).toContain(false)
  })

  it('accepts every condition code of the closed vocabulary', () => {
    for (const code of WEATHER_CONDITION_CODES) {
      expect(shared(withCurrent({ conditionCode: code }))).toEqual([])
    }
  })

  it('accepts the contract fixtures (two forecasts that disagree, WX-003)', () => {
    for (const fixture of WEATHER_FORECAST_FIXTURES) {
      expect(shared(fixture.payload as unknown as JsonObject)).toEqual([])
    }
  })
})

describe('forecast rules beyond the guard', () => {
  it('checks zone existence only when slugs are known', () => {
    expect(validateForecast(subject(basePayload()), { knownZoneSlugs: ['harbor-point'] }).map(p => p.field))
      .toEqual(['zone'])
    expect(validateForecast(subject(basePayload()), { knownZoneSlugs: ['kestrel-county-north'] })).toEqual([])
  })

  it('needs a headline and an outlet, and alt text on imagery', () => {
    expect(validateForecast(subject(basePayload(), { headline: '', outletId: '' })).map(p => p.field))
      .toEqual(['headline', 'outlet'])
    const noAlt = subject(basePayload(), { heroMediaId: 'm', media: [{ mediaId: 'm', alt: null }] })
    expect(validateForecast(noAlt).map(p => p.field)).toEqual(['imagery'])
  })

  it('an optional note may be null but not blank text', () => {
    expect(shared(basePayload({ uncertaintyNote: null }))).toEqual([])
    expect(shared(basePayload({ uncertaintyNote: '   ' })).map(p => p.field)).toEqual(['uncertaintyNote'])
  })

  it('forecastReadiness is ready or joins the problems', () => {
    expect(forecastReadiness(subject(basePayload()))).toEqual({ ready: true })
    expect(forecastReadiness(subject(basePayload({ periods: [] }))).message).toContain('Add at least one period.')
  })

  it('allows 14 periods and the limit constants are the contract\'s', () => {
    expect(WEATHER_LIMITS.maxPeriods).toBe(14)
  })
})

describe('the forecast payload', () => {
  it('uses exactly the contract key lists', () => {
    const written = writeForecastPayload(readForecastForm(basePayload(), TZ), TZ)
    expect(Object.keys(written).sort()).toEqual([...FORECAST_PAYLOAD_KEYS].sort())
    expect(Object.keys(written.current as object).sort()).toEqual([...FORECAST_CURRENT_KEYS].sort())
    const first = (written.periods as object[])[0] ?? {}
    expect(Object.keys(first).sort()).toEqual([...FORECAST_PERIOD_KEYS].sort())
  })

  it('round-trips a stored payload (observed time shown in the exercise zone)', () => {
    const stored = basePayload()
    const form = readForecastForm(stored, TZ)
    expect(form.current.observedLocal).toBe('2026-12-02T08:00')
    expect(writeForecastPayload(form, TZ)).toEqual(stored)
  })

  it('writes the unused side of a period as null, for a single and for a pair', () => {
    const pair = basePayload({ periods: [period({ tempF: null, hiF: 50, loF: 38 })] })
    const form = readForecastForm(pair, TZ)
    expect(form.periods[0]?.mode).toBe('range')
    const written = writeForecastPayload(form, TZ).periods as Array<Record<string, unknown>>
    expect(written[0]).toMatchObject({ tempF: null, hiF: 50, loF: 38 })
    const first = form.periods[0]
    if (first === undefined) throw new Error('no period')
    const single = writeForecastPayload(
      { ...form, periods: [{ ...first, mode: 'single', temp: '44' }] },
      TZ,
    )
    expect((single.periods as Array<Record<string, unknown>>)[0])
      .toMatchObject({ tempF: 44, hiF: null, loF: null })
  })

  it('writes text that is not a number as null, never NaN, and blank notes as null', () => {
    const form = readForecastForm(basePayload(), TZ)
    const written = writeForecastPayload({
      ...form,
      current: { ...form.current, tempF: '-' },
      discussion: '  ',
    }, TZ)
    expect((written.current as Record<string, unknown>).tempF).toBeNull()
    expect(written.discussion).toBeNull()
  })

  it('an empty payload reads as one blank period', () => {
    expect(readForecastForm({}, TZ).periods).toHaveLength(1)
  })
})

describe('cloning the current forecast', () => {
  it('builds a form from a site read with observed time set to the given scenario time', () => {
    const payload = FIXTURE.payload
    const form = formFromSite(
      payload.zoneSlug, payload.current, payload.periods, payload.discussion,
      payload.uncertaintyNote, '2026-12-02T10:00',
    )
    expect(form.zoneSlug).toBe(payload.zoneSlug)
    expect(form.current.observedLocal).toBe('2026-12-02T10:00')
    expect(form.periods).toHaveLength(payload.periods.length)
    const written = writeForecastPayload(form, TZ)
    expect(isForecastPayload(written)).toBe(true)
  })

  it('a zone with no conditions clones to blank conditions but keeps the periods', () => {
    const periods = FIXTURE.payload.periods
    const form = formFromSite('harbor-point', null, periods, null, null, '2026-12-02T10:00')
    expect(form.current.tempF).toBe('')
    expect(form.periods).toHaveLength(periods.length)
  })
})
