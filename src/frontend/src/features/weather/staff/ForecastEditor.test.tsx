/**
 * Weather story 11, AC "Forecast editor": a zone, current conditions, 1..14 periods (condition
 * code with icon + text), a discussion and an optional uncertainty note, "start from the zone's
 * current forecast", imagery, the live preview (the site's own components), the read-only state
 * and accessibility.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { renderRunSheet } from '@/features/controller/runSheet/runSheetTestHarness'
import { resetContentMock } from '@/features/controller/content/contentMock'
import { zonedLocalToInstant } from '@/features/controller/content/zonedTime'
import { MOCK_SCENARIO_TIME_ZONE } from '@/core/clock'
import { pinScenarioClock, resetExerciseClock, seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import { WEATHER_LIMITS, WEATHER_SITE_FIXTURE, isForecastPayload } from '@/features/weather/contract'
import { ForecastEditor } from './ForecastEditor'
import { EditorHost, blank, heldDraft, heldPayload, weatherOutlet } from './staffTestKit'

const TZ = MOCK_SCENARIO_TIME_ZONE

beforeEach(() => {
  resetContentMock()
  resetExerciseClock()
  pinScenarioClock('2026-12-02T14:00:00Z')
})

async function open(host: Partial<Parameters<typeof EditorHost>[0]> = {}) {
  const outlet = await weatherOutlet()
  const result = renderRunSheet(
    <EditorHost
      Editor={ForecastEditor}
      kind="forecast"
      initial={blank('forecast', outlet)}
      outlet={outlet}
      {...host}
    />,
  )
  await screen.findByTestId('forecast-editor')
  await screen.findByRole('option', { name: 'Northern Kestrel County' })
  return result
}

const set = (testId: string, value: string) =>
  fireEvent.change(screen.getByTestId(testId), { target: { value } })

function fillCurrent() {
  set('forecast-zone', 'kestrel-county-north')
  set('current-temp', '58')
  set('current-condition', 'Partly Cloudy')
  set('current-condition-code', 'partly_cloudy')
  set('current-wind-mph', '12')
  set('current-wind-dir', 'SW')
  set('current-humidity', '61')
  set('current-observed', '2026-12-02T09:00')
}

function fillPeriod(n: number, over: Record<string, string> = {}) {
  const values = {
    label: 'Tonight', temp: '41', precip: '20', condition: 'Cloudy', code: 'cloudy',
    wind: 'SW 10 mph', detail: 'Cloudy with a light breeze.', ...over,
  }
  set(`period-${n}-label`, values.label)
  if (values.temp !== '') set(`period-${n}-temp`, values.temp)
  set(`period-${n}-precip`, values.precip)
  set(`period-${n}-condition`, values.condition)
  set(`period-${n}-code`, values.code)
  set(`period-${n}-wind`, values.wind)
  set(`period-${n}-detail`, values.detail)
}

describe('the forecast form', () => {
  it('writes a payload that satisfies the contract guard', async () => {
    await open()
    fillCurrent()
    fillPeriod(1)
    set('forecast-discussion', 'A front arrives overnight.')
    set('forecast-uncertainty', 'Timing could shift by three hours.')
    const payload = heldPayload()
    expect(isForecastPayload(payload)).toBe(true)
    expect(payload).toMatchObject({
      zoneSlug: 'kestrel-county-north',
      discussion: 'A front arrives overnight.',
      uncertaintyNote: 'Timing could shift by three hours.',
    })
    expect((payload.current as Record<string, unknown>).observedScenarioTime)
      .toBe(zonedLocalToInstant('2026-12-02T09:00', TZ)?.toISOString())
  })

  it('offers the exercise zones, and a blank headline starts as "Forecast for {zone}"', async () => {
    await open()
    set('forecast-zone', 'kestrel-county-north')
    expect(heldDraft().headline).toBe('Forecast for Northern Kestrel County')
    // A headline the controller already wrote is never overwritten.
    set('forecast-headline', 'My own headline')
    set('forecast-zone', 'harbor-point')
    expect(heldDraft().headline).toBe('My own headline')
  })

  it('keeps the first generated headline through later zone changes (not from a link)', async () => {
    await open()
    set('forecast-zone', 'kestrel-county-north')
    set('forecast-zone', 'harbor-point')
    expect(heldDraft().headline).toBe('Forecast for Northern Kestrel County')
    set('forecast-zone', '')
    set('forecast-zone', 'harbor-point')
    expect(heldDraft().headline).toBe('Forecast for Northern Kestrel County')
  })

  it('never moves a stored headline that reads like a generated one', async () => {
    const outlet = await weatherOutlet()
    await open({
      initial: blank('forecast', outlet, {
        headline: 'Forecast for Northern Kestrel County',
        payload: { zoneSlug: 'kestrel-county-north' },
      }),
    })
    set('forecast-zone', 'harbor-point')
    expect(heldDraft().payload).toMatchObject({ zoneSlug: 'harbor-point' })
    expect(heldDraft().headline).toBe('Forecast for Northern Kestrel County')
  })

  it('the condition code is picked with icon + text', async () => {
    await open()
    set('current-condition-code', 'rain')
    const icon = screen.getByTestId('current-condition-code-icon')
    expect(icon.querySelector('svg')).not.toBeNull()
    expect(within(screen.getByTestId('current-condition-code')).getByRole('option', { name: 'Rain' })).toBeInTheDocument()
    expect((heldPayload().current as Record<string, unknown>).conditionCode).toBe('rain')
  })

  it('a period is a single temperature or a high and low pair', async () => {
    await open()
    fillPeriod(1)
    set('period-1-mode', 'range')
    expect(screen.queryByTestId('period-1-temp')).not.toBeInTheDocument()
    set('period-1-hi', '52')
    set('period-1-lo', '39')
    expect((heldPayload().periods as Array<Record<string, unknown>>)[0]).toMatchObject({
      tempF: null, hiF: 52, loF: 39,
    })
    set('period-1-mode', 'single')
    set('period-1-temp', '44')
    expect((heldPayload().periods as Array<Record<string, unknown>>)[0]).toMatchObject({
      tempF: 44, hiF: null, loF: null,
    })
  })

  it('has 1 to 14 periods: the last cannot be removed, the 14th is the cap', async () => {
    // Start from 13 stored periods so the cap is reached with one click, not thirteen.
    const outlet = await weatherOutlet()
    const periods = Array.from({ length: WEATHER_LIMITS.maxPeriods - 1 }, (_, i) => ({ label: `P${i + 1}` }))
    await open({ initial: blank('forecast', outlet, { payload: { periods } }) })
    expect(screen.getAllByTestId('forecast-period')).toHaveLength(13)
    expect(screen.getByTestId('forecast-add-period')).not.toBeDisabled()
    fireEvent.click(screen.getByTestId('forecast-add-period'))
    expect(screen.getAllByTestId('forecast-period')).toHaveLength(14)
    expect(screen.getByTestId('forecast-add-period')).toBeDisabled()
    expect(screen.getByTestId('forecast-add-period')).toHaveAttribute('title', expect.stringContaining('at most 14'))
    fireEvent.click(screen.getByTestId('period-14-remove'))
    expect(screen.getAllByTestId('forecast-period')).toHaveLength(13)
    expect((heldPayload().periods as unknown[]).length).toBe(13)
  })

  it('a single period has no remove button', async () => {
    await open()
    expect(screen.queryByTestId('period-1-remove')).not.toBeInTheDocument()
  })

  it('keeps a half-typed number as typed and writes null until it is a number', async () => {
    await open()
    set('current-temp', '-')
    expect((screen.getByTestId('current-temp') as HTMLInputElement).value).toBe('-')
    expect((heldPayload().current as Record<string, unknown>).tempF).toBeNull()
    set('current-temp', '-4')
    expect((heldPayload().current as Record<string, unknown>).tempF).toBe(-4)
  })

  it('summarises what stops Publish, then says ready', async () => {
    await open()
    expect(screen.getByTestId('forecast-readiness')).toHaveTextContent('Add a headline.')
    fillCurrent()
    fillPeriod(1)
    set('forecast-headline', 'Forecast for Northern Kestrel County')
    await waitFor(() => expect(screen.getByTestId('forecast-readiness')).toHaveTextContent('Ready to publish'))
  })
})

describe('start from the current forecast (WX-003)', () => {
  it('needs a zone first', async () => {
    await open()
    expect(screen.getByTestId('forecast-clone-button')).toBeDisabled()
  })

  it('copies the zone\'s published forecast into an empty form, with observed time at scenario now', async () => {
    await open()
    set('forecast-zone', 'kestrel-county-north')
    fireEvent.click(screen.getByTestId('forecast-clone-button'))
    const periods = WEATHER_SITE_FIXTURE.forecast?.periods ?? []
    await waitFor(() => expect(screen.getAllByTestId('forecast-period')).toHaveLength(periods.length))
    expect((screen.getByTestId('period-1-label') as HTMLInputElement).value).toBe(periods[0]?.label)
    expect((screen.getByTestId('current-temp') as HTMLInputElement).value)
      .toBe(String(WEATHER_SITE_FIXTURE.conditions?.tempF))
    // 14:00Z is 09:00 in the exercise zone.
    expect((screen.getByTestId('current-observed') as HTMLInputElement).value).toBe('2026-12-02T09:00')
    expect(isForecastPayload(heldPayload())).toBe(true)
  })

  it('asks before replacing what was typed, and Keep mine changes nothing', async () => {
    await open()
    set('forecast-zone', 'kestrel-county-north')
    set('period-1-label', 'My period')
    fireEvent.click(screen.getByTestId('forecast-clone-button'))
    expect(screen.getByTestId('forecast-clone-confirm')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('forecast-clone-keep'))
    expect((screen.getByTestId('period-1-label') as HTMLInputElement).value).toBe('My period')
    fireEvent.click(screen.getByTestId('forecast-clone-button'))
    fireEvent.click(screen.getByTestId('forecast-clone-replace'))
    await waitFor(() => expect((screen.getByTestId('period-1-label') as HTMLInputElement).value)
      .not.toBe('My period'))
  })

  it('says so when the zone has no published forecast', async () => {
    await open()
    set('forecast-zone', 'harbor-point')
    fireEvent.click(screen.getByTestId('forecast-clone-button'))
    expect(await screen.findByText('This zone has no published forecast to start from.')).toBeInTheDocument()
  })
})

describe('the live preview', () => {
  it('draws the site\'s own conditions and periods from the draft, in the Weather Desk skin', async () => {
    await open()
    expect(screen.getByTestId('weather-preview-no-conditions')).toBeInTheDocument()
    fillCurrent()
    fillPeriod(1)
    const body = screen.getByTestId('forecast-preview-body')
    expect(within(body).getByTestId('weather-current-conditions')).toHaveTextContent('58')
    expect(within(body).getByTestId('weather-forecast-periods')).toHaveTextContent('Tonight')
    expect(within(body).getAllByTestId('weather-condition').length).toBeGreaterThan(0)
  })

  it('shows a half-typed period as a hint, never half-rendered', async () => {
    await open()
    set('period-1-label', 'Tonight')
    expect(screen.getByTestId('weather-preview-no-periods')).toBeInTheDocument()
  })

  it('cancels link clicks inside the preview', async () => {
    await open()
    fillCurrent()
    fillPeriod(1)
    const link = within(screen.getByTestId('forecast-preview-body')).getByTestId('weather-forecast-permalink')
    expect(fireEvent.click(link)).toBe(false)
  })
})

describe('inside an outer router (the real console)', () => {
  it('mounts the editor and its preview without a nested-router error', async () => {
    const outlet = await weatherOutlet()
    renderRunSheet(
      <MemoryRouter>
        <EditorHost Editor={ForecastEditor} kind="forecast" initial={blank('forecast', outlet)} outlet={outlet} />
      </MemoryRouter>,
    )
    await screen.findByTestId('forecast-editor')
    await screen.findByRole('option', { name: 'Northern Kestrel County' })
    fillCurrent()
    fillPeriod(1)
    expect(within(screen.getByTestId('forecast-preview-body')).getByTestId('weather-forecast-periods'))
      .toHaveTextContent('Tonight')
  })
})

describe('the discussion counter (review L-2)', () => {
  it('counts UTF-16 units, so 3 emoji read 6', async () => {
    await open()
    set('forecast-discussion', '\u{1F32A}'.repeat(3))
    expect(screen.getByTestId('forecast-discussion').closest('div')?.parentElement?.textContent)
      .toContain('6 of 4000')
  })
})

describe('the low temperature (L-3)', () => {
  it('shows its own error once touched, on the low field', async () => {
    await open()
    fillCurrent()
    fillPeriod(1)
    set('period-1-mode', 'range')
    set('period-1-hi', '40')
    const lo = screen.getByTestId('period-1-lo')
    fireEvent.change(lo, { target: { value: '55' } })
    fireEvent.blur(lo)
    await waitFor(() => expect(lo).toHaveAttribute('aria-invalid', 'true'))
    expect(lo.getAttribute('aria-describedby')).not.toBeNull()
    expect(document.getElementById(lo.getAttribute('aria-describedby') ?? '')?.textContent)
      .toContain('the high cannot be below the low')
  })
})

describe('server validation and the read-only state', () => {
  it('shows the server\'s messages at the top', async () => {
    await open({ validation: ['The zone does not exist.'] })
    expect(screen.getByTestId('forecast-validation')).toHaveAttribute('role', 'alert')
    expect(screen.getByTestId('forecast-validation')).toHaveTextContent('The zone does not exist.')
  })

  it('read-only: no mutating control exists and fields cannot change', async () => {
    await open({ readOnly: true })
    for (const absent of ['forecast-clone-button', 'forecast-add-period', 'period-1-remove', 'current-observed-now']) {
      expect(screen.queryByTestId(absent)).not.toBeInTheDocument()
    }
    expect(screen.queryByRole('button', { name: /Upload imagery|From library/ })).not.toBeInTheDocument()
    expect((screen.getByTestId('forecast-zone') as HTMLSelectElement).disabled).toBe(true)
    set('current-temp', '99')
    expect((heldPayload().current as Record<string, unknown> | undefined)?.tempF).toBeUndefined()
  })
})

describe('accessibility (NFR-001)', () => {
  it('has no serious or critical axe violation, filled in', async () => {
    const { container } = await open()
    fillCurrent()
    fillPeriod(1)
    expect(await seriousAxeViolations(container)).toEqual([])
  })
})
