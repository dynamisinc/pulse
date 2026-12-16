/**
 * features/weather/staff/model/forecastModel.ts
 * ---------------------------------------------------------------------------
 * The `forecast` editor's model (weather-source story 11, WX-003, WX-013; payload contract:
 * story 01). STAFF world, pure, no React.
 *
 * The form holds every number as TEXT (so "-" or "7" mid-typing is never rewritten) and the
 * observed time as exercise-zone `datetime-local` text; `writeForecastPayload` turns them into the
 * contract shape (a number that is not a number is written `null`, which the validator reports).
 * Each period is a single temperature OR a high / low pair, chosen per period; the unused side is
 * written `null` (the contract allows exactly one). `validateForecast` mirrors story 01's forecast
 * rules and `forecastModel.test.ts` requires it to agree with `isForecastPayload`.
 *
 * A later forecast for the same zone may say something different from the earlier one (WX-003):
 * nothing here ties issuances together.
 */

import type { JsonObject } from '@/features/channels/contract'
import { isIsoScenarioTime, isSlug } from '@/features/channels/contract'
import {
  WEATHER_LIMITS,
  isWeatherConditionCode,
  type ForecastCurrent,
  type ForecastPeriod,
  type WeatherConditionCode,
} from '@/features/weather/contract'
import { instantToZonedLocal, zonedLocalToInstant } from '@/features/controller/content/zonedTime'
import { HEADLINE_UNITS_MAX, codePoints, measured, units } from './text'
import { imageryProblem, type Problem } from './productModel'

export interface PeriodForm {
  readonly label: string
  readonly mode: 'single' | 'range'
  readonly temp: string
  readonly hi: string
  readonly lo: string
  readonly condition: string
  readonly conditionCode: WeatherConditionCode | ''
  readonly precipPct: string
  readonly windText: string
  readonly detail: string
}

export interface CurrentForm {
  readonly tempF: string
  readonly condition: string
  readonly conditionCode: WeatherConditionCode | ''
  readonly windMph: string
  readonly windDir: string
  readonly humidityPct: string
  readonly observedLocal: string
}

export interface ForecastForm {
  readonly zoneSlug: string
  readonly current: CurrentForm
  readonly periods: readonly PeriodForm[]
  readonly discussion: string
  readonly uncertaintyNote: string
}

export const BLANK_CURRENT: CurrentForm = {
  tempF: '', condition: '', conditionCode: '', windMph: '', windDir: '', humidityPct: '', observedLocal: '',
}

export const BLANK_PERIOD: PeriodForm = {
  label: '', mode: 'single', temp: '', hi: '', lo: '', condition: '', conditionCode: '',
  precipPct: '', windText: '', detail: '',
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}
const asText = (value: unknown): string => (typeof value === 'string' ? value : '')
const asNumberText = (value: unknown): string => (typeof value === 'number' ? String(value) : '')

function localOf(value: unknown, timeZone: string): string {
  if (typeof value !== 'string') return ''
  const instant = new Date(value)
  return Number.isNaN(instant.getTime()) ? '' : instantToZonedLocal(instant, timeZone)
}

function periodFormOf(raw: unknown): PeriodForm {
  const c = asRecord(raw)
  const range = c?.tempF === null || c?.tempF === undefined
    ? typeof c?.hiF === 'number' || typeof c?.loF === 'number'
    : false
  return {
    label: asText(c?.label),
    mode: range ? 'range' : 'single',
    temp: asNumberText(c?.tempF),
    hi: asNumberText(c?.hiF),
    lo: asNumberText(c?.loF),
    condition: asText(c?.condition),
    conditionCode: isWeatherConditionCode(c?.conditionCode) ? c.conditionCode : '',
    precipPct: asNumberText(c?.precipPct),
    windText: asText(c?.windText),
    detail: asText(c?.detail),
  }
}

/** The form for a stored payload (an empty payload gives one blank period). */
export function readForecastForm(payload: JsonObject, timeZone: string): ForecastForm {
  const current = asRecord(payload.current)
  const periods = Array.isArray(payload.periods) ? payload.periods.map(periodFormOf) : []
  return {
    zoneSlug: asText(payload.zoneSlug),
    current: {
      tempF: asNumberText(current?.tempF),
      condition: asText(current?.condition),
      conditionCode: isWeatherConditionCode(current?.conditionCode) ? current.conditionCode : '',
      windMph: asNumberText(current?.windMph),
      windDir: asText(current?.windDir),
      humidityPct: asNumberText(current?.humidityPct),
      observedLocal: localOf(current?.observedScenarioTime, timeZone),
    },
    periods: periods.length > 0 ? periods : [BLANK_PERIOD],
    discussion: asText(payload.discussion),
    uncertaintyNote: asText(payload.uncertaintyNote),
  }
}

/** A typed number, or `null` when blank or not a number (the validator reports it). */
export function numberOrNull(text: string): number | null {
  if (text.trim() === '') return null
  const value = Number(text)
  return Number.isFinite(value) ? value : null
}

function isoOf(local: string, timeZone: string): string {
  const instant = zonedLocalToInstant(local, timeZone)
  return instant === null ? '' : instant.toISOString()
}

const orNull = (text: string): string | null => (text.trim() === '' ? null : text.trim())

/** The forecast payload for a form. */
export function writeForecastPayload(form: ForecastForm, timeZone: string): JsonObject {
  const c = form.current
  return {
    zoneSlug: form.zoneSlug,
    current: {
      tempF: numberOrNull(c.tempF),
      condition: c.condition.trim(),
      conditionCode: c.conditionCode,
      windMph: numberOrNull(c.windMph),
      windDir: c.windDir.trim(),
      humidityPct: numberOrNull(c.humidityPct),
      observedScenarioTime: isoOf(c.observedLocal, timeZone),
    },
    periods: form.periods.map(period => ({
      label: period.label.trim(),
      tempF: period.mode === 'single' ? numberOrNull(period.temp) : null,
      hiF: period.mode === 'range' ? numberOrNull(period.hi) : null,
      loF: period.mode === 'range' ? numberOrNull(period.lo) : null,
      condition: period.condition.trim(),
      conditionCode: period.conditionCode,
      precipPct: numberOrNull(period.precipPct),
      windText: period.windText.trim(),
      detail: period.detail.trim(),
    })),
    discussion: orNull(form.discussion),
    uncertaintyNote: orNull(form.uncertaintyNote),
  }
}

export interface ForecastDraftSubject {
  readonly headline: string
  readonly outletId: string
  readonly heroMediaId: string | null
  readonly media: ReadonlyArray<{ readonly mediaId: string, readonly alt: string | null }>
  readonly payload: JsonObject
}

export interface ValidateForecastOptions {
  readonly knownZoneSlugs?: readonly string[]
}

const whole = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max

const text = (value: unknown, max: number): boolean =>
  typeof value === 'string' && measured(value).length > 0 && units(measured(value)) <= max

/** Every problem with a forecast draft (empty = ready). Mirrors story 01's forecast validator. */
export function validateForecast(
  draft: ForecastDraftSubject,
  options: ValidateForecastOptions = {},
): Problem[] {
  const problems: Problem[] = []
  const add = (field: string, message: string) => problems.push({ field, message })
  const p = draft.payload

  if (draft.headline.trim() === '') add('headline', 'Add a headline.')
  else if (
    codePoints(draft.headline.trim()) > WEATHER_LIMITS.headlineMaxLength
    || units(draft.headline.trim()) > HEADLINE_UNITS_MAX
  ) {
    add('headline', `The headline is over ${WEATHER_LIMITS.headlineMaxLength} characters.`)
  }
  if (draft.outletId === '') add('outlet', 'Choose an outlet.')

  if (!isSlug(p.zoneSlug)) add('zone', 'Choose a zone.')
  else if (options.knownZoneSlugs !== undefined && !options.knownZoneSlugs.includes(p.zoneSlug)) {
    add('zone', `Not a zone in this exercise: ${p.zoneSlug}.`)
  }

  const c = asRecord(p.current) ?? {}
  if (!whole(c.tempF, WEATHER_LIMITS.minTempF, WEATHER_LIMITS.maxTempF)) {
    add('current.tempF', `Enter a whole temperature from ${WEATHER_LIMITS.minTempF} to ${WEATHER_LIMITS.maxTempF} F.`)
  }
  if (!text(c.condition, WEATHER_LIMITS.shortTextMaxLength)) add('current.condition', 'Describe the conditions in words.')
  if (!isWeatherConditionCode(c.conditionCode)) add('current.conditionCode', 'Choose a condition icon.')
  if (!whole(c.windMph, 0, WEATHER_LIMITS.maxWindMph)) {
    add('current.windMph', `Enter a whole wind speed from 0 to ${WEATHER_LIMITS.maxWindMph} mph.`)
  }
  if (!text(c.windDir, WEATHER_LIMITS.windDirMaxLength)) {
    add('current.windDir', `Enter a wind direction (up to ${WEATHER_LIMITS.windDirMaxLength} characters).`)
  }
  if (!whole(c.humidityPct, 0, 100)) add('current.humidityPct', 'Enter a whole humidity from 0 to 100.')
  if (!isIsoScenarioTime(c.observedScenarioTime)) add('current.observed', 'Set when this was observed.')

  const periods = Array.isArray(p.periods) ? p.periods : []
  if (periods.length < 1) add('periods', 'Add at least one period.')
  else if (periods.length > WEATHER_LIMITS.maxPeriods) {
    add('periods', `Use at most ${WEATHER_LIMITS.maxPeriods} periods.`)
  }
  periods.forEach((raw, index) => {
    const period = asRecord(raw) ?? {}
    const at = (key: string) => `periods.${index}.${key}`
    const n = index + 1
    const temps = [period.tempF, period.hiF, period.loF]
    const { minTempF, maxTempF } = WEATHER_LIMITS
    const tempOk = temps.every(t => t === null || whole(t, minTempF, maxTempF))
    const single = period.tempF !== null && period.hiF === null && period.loF === null
    const pair = period.tempF === null && typeof period.hiF === 'number' && typeof period.loF === 'number'
    if (!tempOk || !(single || pair)) {
      add(at('temp'), `Period ${n}: enter a whole temperature, or a high and a low.`)
    } else if (pair && (period.hiF as number) < (period.loF as number)) {
      add(at('temp'), `Period ${n}: the high cannot be below the low.`)
    }
    if (!text(period.label, WEATHER_LIMITS.shortTextMaxLength)) add(at('label'), `Period ${n}: add a label.`)
    if (!text(period.condition, WEATHER_LIMITS.shortTextMaxLength)) add(at('condition'), `Period ${n}: describe the conditions.`)
    if (!isWeatherConditionCode(period.conditionCode)) add(at('conditionCode'), `Period ${n}: choose a condition icon.`)
    if (!whole(period.precipPct, 0, 100)) add(at('precipPct'), `Period ${n}: precipitation must be a whole number from 0 to 100.`)
    if (!text(period.windText, WEATHER_LIMITS.shortTextMaxLength)) add(at('windText'), `Period ${n}: describe the wind.`)
    if (!text(period.detail, WEATHER_LIMITS.periodDetailMaxLength)) {
      add(at('detail'), `Period ${n}: add detail (up to ${WEATHER_LIMITS.periodDetailMaxLength} characters).`)
    }
  })

  for (const [key, max, label] of [
    ['discussion', WEATHER_LIMITS.discussionMaxLength, 'The discussion'],
    ['uncertaintyNote', WEATHER_LIMITS.uncertaintyNoteMaxLength, 'The uncertainty note'],
  ] as const) {
    const value = p[key]
    if (value !== null && value !== undefined && !text(value, max)) {
      add(key, `${label} must be 1 to ${max} characters, or empty.`)
    }
  }

  if (imageryProblem(draft)) add('imagery', 'Add alt text for the imagery.')
  return problems
}

/** `isReadyToPublish` for the registry. */
export function forecastReadiness(
  draft: ForecastDraftSubject,
): { readonly ready: boolean, readonly message?: string } {
  const problems = validateForecast(draft)
  return problems.length === 0
    ? { ready: true }
    : { ready: false, message: problems.map(problem => problem.message).join(' ') }
}

/** A form from a published site read (conditions + periods), for "clone the current forecast". */
export function formFromSite(
  zoneSlug: string,
  conditions: ForecastCurrent | null,
  periods: readonly ForecastPeriod[],
  discussion: string | null,
  uncertaintyNote: string | null,
  observedLocal: string,
): ForecastForm {
  return {
    zoneSlug,
    current: conditions === null
      ? { ...BLANK_CURRENT, observedLocal }
      : {
        tempF: String(conditions.tempF),
        condition: conditions.condition,
        conditionCode: conditions.conditionCode,
        windMph: String(conditions.windMph),
        windDir: conditions.windDir,
        humidityPct: String(conditions.humidityPct),
        observedLocal,
      },
    periods: periods.length === 0
      ? [BLANK_PERIOD]
      : periods.map(period => periodFormOf(period)),
    discussion: discussion ?? '',
    uncertaintyNote: uncertaintyNote ?? '',
  }
}
