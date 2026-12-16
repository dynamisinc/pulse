/**
 * Weather story 08 (#759), the page as PRESENTATION over a resolved site read (fixtures from
 * story 03). One describe per acceptance criterion. Data wiring and the fail-closed read are in
 * `WeatherSiteContainer.test.tsx`; the page keeps its own scenario-time and live behaviour here.
 */
import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pinScenarioClock, resetExerciseClock } from '@/features/channels/primitives/primitivesTestUtils'
import {
  WEATHER_SITE_EMPTY_ZONE_FIXTURE,
  WEATHER_SITE_FIXTURE,
  WEATHER_SITE_NO_CLOCK_FIXTURE,
  WEATHER_SITE_WATCH_PRODUCT,
  type WeatherSiteDto,
} from '@/features/weather/contract'
import { readSrcFile } from '@/test/readSource'
import { WeatherHomePage } from './WeatherHomePage'

vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'America/Chicago' }),
  useOptionalExerciseContext: () => undefined,
}))

// 08:40 at -06:00, the fixtures' server now.
const NOW = '2026-12-02T14:40:00Z'

beforeEach(() => {
  pinScenarioClock(NOW)
})
afterEach(() => {
  resetExerciseClock()
  vi.useRealTimers()
})

function renderPage(site: WeatherSiteDto = WEATHER_SITE_FIXTURE, onSelectZone = vi.fn()) {
  const view = render(
    <MemoryRouter>
      <WeatherHomePage site={site} onSelectZone={onSelectZone} />
    </MemoryRouter>,
  )
  return { ...view, onSelectZone }
}

describe('AC Anatomy', () => {
  it('puts the alerts panel first in the DOM, before conditions and the forecast', () => {
    renderPage()
    const alerts = screen.getByTestId('weather-alerts-panel')
    const conditions = screen.getByTestId('weather-current-conditions')
    const forecast = screen.getByTestId('weather-forecast')
    const FOLLOWING = Node.DOCUMENT_POSITION_FOLLOWING
    expect(alerts.compareDocumentPosition(conditions) & FOLLOWING).toBeTruthy()
    expect(conditions.compareDocumentPosition(forecast) & FOLLOWING).toBeTruthy()
    // The layout's first column is the alerts rail (CSS puts it left from 900 px).
    const layout = screen.getByTestId('weather-site-layout')
    expect(layout.firstElementChild).toContainElement(alerts)
  })

  it('shows temperature, condition as icon AND text, wind, humidity and "Observed {time}"', () => {
    renderPage()
    const panel = screen.getByTestId('weather-current-conditions')
    expect(within(panel).getByText('60°F')).toBeInTheDocument()
    const condition = within(panel).getByTestId('weather-condition')
    expect(condition).toHaveTextContent('Partly Cloudy')
    expect(condition.querySelector('svg')).not.toBeNull()
    expect(condition.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
    expect(within(panel).getByText('S 12 mph')).toBeInTheDocument()
    expect(within(panel).getByText('74%')).toBeInTheDocument()
    // 14:25Z in America/Chicago, never the browser zone.
    expect(panel).toHaveTextContent(/Observed.*8:25/)
  })

  it('lists the forecast periods with label, temperature or hi/lo, icon + text, precip and detail', () => {
    renderPage()
    const periods = screen.getAllByTestId('weather-forecast-period')
    expect(periods).toHaveLength(2)
    expect(within(periods[0] as HTMLElement).getByRole('heading', { level: 3 })).toHaveTextContent('This Afternoon')
    expect(periods[0]).toHaveTextContent('74°F')
    expect(periods[0]).toHaveTextContent('Thunderstorms Likely')
    expect(periods[0]).toHaveTextContent('Precipitation 70%')
    expect(periods[0]).toHaveTextContent('Thunderstorms likely after 1 PM.')
    expect(periods[1]).toHaveTextContent('High 58°F / Low 41°F')
    for (const period of periods) {
      expect(within(period as HTMLElement).getByTestId('weather-condition').querySelector('svg')).not.toBeNull()
    }
  })

  it('shows "Issued {time}" and a link to the forecast permalink', () => {
    renderPage()
    const forecast = screen.getByTestId('weather-forecast')
    expect(forecast).toHaveTextContent(/Issued.*5:00/)
    expect(within(forecast).getByTestId('weather-forecast-permalink'))
      .toHaveAttribute('href', WEATHER_SITE_FIXTURE.forecast?.permalink)
  })

  it('shows plain empty states when there are no conditions or forecast (never an empty box)', () => {
    renderPage({ ...WEATHER_SITE_EMPTY_ZONE_FIXTURE, conditions: null })
    expect(screen.getByText('No current conditions are available for Harbor Point.')).toBeInTheDocument()
    expect(screen.getByText('No forecast has been issued for Harbor Point.')).toBeInTheDocument()
  })
})

describe('AC Zone selector (WX-004)', () => {
  it('is a labelled, keyboard-operable select that reports the chosen zone', async () => {
    const { onSelectZone } = renderPage()
    const select = screen.getByRole('combobox', { name: 'Zone' })
    expect(select).toHaveValue('kestrel-county-north')
    await userEvent.selectOptions(select, 'harbor-point')
    // Changing the select alone never navigates (WCAG 3.2.2): the "Show" button does.
    expect(onSelectZone).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Show' }))
    expect(onSelectZone).toHaveBeenCalledTimes(1)
    expect(onSelectZone).toHaveBeenCalledWith('harbor-point')
    // A native select: in the tab order, operable by arrow keys / type-ahead on every platform.
    expect(select.tagName).toBe('SELECT')
    expect(select).not.toHaveAttribute('tabindex', '-1')
  })

  it('"Show" on the zone already shown does not navigate; it moves focus to the heading', async () => {
    const { onSelectZone } = renderPage()
    await userEvent.click(screen.getByRole('button', { name: 'Show' }))
    expect(onSelectZone).not.toHaveBeenCalled()
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus()
  })

  it('is hidden when the exercise has one zone', () => {
    const [only] = WEATHER_SITE_FIXTURE.zones
    if (only === undefined) throw new Error('fixture has no zone')
    renderPage({ ...WEATHER_SITE_FIXTURE, zones: [only] })
    expect(screen.queryByTestId('weather-zone-selector')).toBeNull()
  })

  it('names the selected zone in the heading and in every panel', () => {
    renderPage(WEATHER_SITE_EMPTY_ZONE_FIXTURE)
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Weather for Harbor Point')
    expect(screen.getByRole('heading', { name: 'Active alerts for Harbor Point' })).toBeInTheDocument()
  })
})

describe('AC Alerts panel', () => {
  it('shows chip, headline verbatim as a permalink link, effective/expires and a state word', () => {
    renderPage()
    const alerts = screen.getAllByTestId('weather-alert')
    const warning = alerts[0] as HTMLElement
    expect(within(warning).getByTestId('weather-severity-chip')).toHaveTextContent('WARNING')
    const link = within(warning).getByTestId('weather-alert-link')
    expect(link).toHaveTextContent('Tornado Warning for Northern Kestrel County until 10:30 AM')
    expect(link).toHaveAttribute('href', '/weather/weather-desk/tornado-warning-2')
    expect(within(warning).getByTestId('weather-product-times')).toHaveTextContent(/Effective.*Expires/)
    expect(within(warning).getByTestId('weather-alert-state')).toHaveTextContent('IN EFFECT')
  })

  it('sorts warning before watch before advisory, newest first within a severity (a pending one sorts like any other)', () => {
    renderPage()
    const list = screen.getByTestId('weather-alert-list')
    const types = within(list).getAllByTestId('weather-severity-chip')
      .map(chip => chip.getAttribute('data-product-type'))
    expect(types).toEqual(['warning', 'watch', 'advisory', 'advisory'])
    const states = within(list).getAllByTestId('weather-alert-state').map(node => node.textContent)
    // Within a severity the newest publish instant leads: the pending advisory (08:00) is newer
    // than the active one (06:00).
    expect(states).toEqual(['IN EFFECT', 'IN EFFECT', 'PENDING', 'IN EFFECT'])
  })

  it('never shows a cancel notice, a cancelled or a superseded product as active', () => {
    renderPage()
    const current = within(screen.getByTestId('weather-alert-list'))
    const headlines = current.getAllByTestId('weather-alert-link').map(node => node.textContent)
    expect(headlines.join('|')).not.toMatch(/Flash Flood|Tornado Watch|High Wind/)
    const history = within(screen.getByTestId('weather-alert-history'))
    const rows = history.getAllByTestId('weather-alert')
    const byState = Object.fromEntries(rows.map(r => [
      r.querySelector('a')?.textContent ?? '',
      r.getAttribute('data-alert-state'),
    ]))
    expect(byState['Tornado Watch for Northern Kestrel County until 1 PM']).toBe('replaced')
    expect(byState['Flash Flood Warning for Northern Kestrel County until 11 AM']).toBe('cancelled')
    expect(byState['Flash Flood Warning for Northern Kestrel County is cancelled']).toBe('notice')
    expect(byState['High Wind Advisory until 7 AM']).toBe('expired')
  })

  it('shows an explicit "No active alerts for {zone}" state, not an empty box', () => {
    renderPage(WEATHER_SITE_EMPTY_ZONE_FIXTURE)
    expect(screen.getByTestId('weather-no-alerts')).toHaveTextContent('No active alerts for Harbor Point')
    expect(screen.queryByTestId('weather-alert-list')).toBeNull()
  })

  it('shows "No active alerts" when only ended products remain (all expired)', () => {
    renderPage({ ...WEATHER_SITE_FIXTURE, products: [] })
    expect(screen.getByTestId('weather-no-alerts')).toBeInTheDocument()
  })

  it('renders hostile headline text as text, never markup', () => {
    const hostile: WeatherSiteDto = {
      ...WEATHER_SITE_FIXTURE,
      products: [{
        ...WEATHER_SITE_WATCH_PRODUCT,
        summary: { ...WEATHER_SITE_WATCH_PRODUCT.summary, headline: '<img src=x onerror=alert(1)> Watch' },
      }],
    }
    const { container } = renderPage(hostile)
    expect(container.querySelector('img')).toBeNull()
    expect(screen.getByTestId('weather-alert-link')).toHaveTextContent('<img src=x onerror=alert(1)> Watch')
  })
})

describe('CR-001: window states never come from the wall clock', () => {
  it('keeps the server states when the exercise clock is not started (wall-mirroring), whatever the date', () => {
    resetExerciseClock() // the default clock mirrors wall time
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.parse('2026-12-15T12:00:00Z')) // long after every fixture expiry
    renderPage()
    expect(screen.queryByTestId('weather-no-alerts')).toBeNull()
    const states = screen.getAllByTestId('weather-alert-list').flatMap(list =>
      [...list.querySelectorAll('[data-testid="weather-alert"]')].map(r => r.getAttribute('data-alert-state')))
    expect(states).toEqual(['active', 'active', 'pending', 'active'])
  })

  it('does not turn everything PENDING when the wall date is before the scenario', () => {
    resetExerciseClock()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.parse('2020-01-01T00:00:00Z'))
    renderPage()
    expect(screen.getByTestId('weather-alert-list').querySelectorAll('[data-alert-state="active"]'))
      .toHaveLength(3)
  })
})

describe('AC Live and scenario-clocked: states tick over from scenario now', () => {
  it('flips a watch to EXPIRED when the scenario clock passes its expiry, with no refetch', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] })
    // The watch expires 20:00Z; start just before it.
    pinScenarioClock('2026-12-02T19:59:40Z')
    renderPage()
    const watchLink = screen.getByRole('link', { name: WEATHER_SITE_WATCH_PRODUCT.summary.headline })
    expect(watchLink.closest('[data-testid="weather-alert"]')).toHaveAttribute('data-alert-state', 'active')
    pinScenarioClock('2026-12-02T20:00:30Z')
    act(() => {
      vi.advanceTimersByTime(31_000)
    })
    const row = screen.getByRole('link', { name: WEATHER_SITE_WATCH_PRODUCT.summary.headline })
      .closest('[data-testid="weather-alert"]')
    expect(row).toHaveAttribute('data-alert-state', 'expired')
    expect(within(screen.getByTestId('weather-alert-history')).getByText(WEATHER_SITE_WATCH_PRODUCT.summary.headline))
      .toBeInTheDocument()
  })

  it('a backward scenario jump turns an EXPIRED row back into IN EFFECT', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] })
    pinScenarioClock('2026-12-02T20:30:00Z') // past the watch's 20:00Z expiry
    renderPage()
    const state = () => screen.getByRole('link', { name: WEATHER_SITE_WATCH_PRODUCT.summary.headline })
      .closest('[data-testid="weather-alert"]')?.getAttribute('data-alert-state')
    expect(state()).toBe('expired')
    pinScenarioClock('2026-12-02T14:40:00Z') // a Director jump back
    act(() => {
      vi.advanceTimersByTime(31_000)
    })
    expect(state()).toBe('active')
  })

  it('keeps the server states when no scenario time is known, and never uses the wall clock', () => {
    // A clock far past every expiry would expire everything if the client recomputed from it.
    pinScenarioClock('2031-01-01T00:00:00Z')
    renderPage(WEATHER_SITE_NO_CLOCK_FIXTURE)
    const states = screen.getAllByTestId('weather-alert').filter(row => row.getAttribute('data-alert-state') === 'active')
    expect(states.length).toBeGreaterThan(0)
  })
})

describe('AC Forecast evolution (WX-003)', () => {
  it('adds "Updated {time}" and a link to the earlier forecast when a newer one replaces it', () => {
    const { rerender } = renderPage()
    expect(screen.queryByTestId('weather-forecast-updated')).toBeNull()
    const next: WeatherSiteDto = {
      ...WEATHER_SITE_FIXTURE,
      forecast: WEATHER_SITE_FIXTURE.forecast === null ? null : {
        ...WEATHER_SITE_FIXTURE.forecast,
        issuedScenarioTime: '2026-12-02T08:15:00.0000000-06:00',
        permalink: '/weather/weather-desk/forecast-north-pm',
      },
    }
    rerender(
      <MemoryRouter>
        <WeatherHomePage site={next} onSelectZone={vi.fn()} />
      </MemoryRouter>,
    )
    const updated = screen.getByTestId('weather-forecast-updated')
    expect(updated).toHaveTextContent(/Updated.*8:15/)
    expect(screen.getByTestId('weather-forecast-earlier'))
      .toHaveAttribute('href', WEATHER_SITE_FIXTURE.forecast?.permalink)
    expect(screen.getByTestId('weather-forecast-permalink'))
      .toHaveAttribute('href', '/weather/weather-desk/forecast-north-pm')
  })
})

describe('M-001: the Updated line never lies', () => {
  const withForecast = (issued: string, permalink: string): WeatherSiteDto => ({
    ...WEATHER_SITE_FIXTURE,
    forecast: WEATHER_SITE_FIXTURE.forecast === null ? null : {
      ...WEATHER_SITE_FIXTURE.forecast, issuedScenarioTime: issued, permalink,
    },
  })
  const show = (rerender: ReturnType<typeof renderPage>['rerender'], site: WeatherSiteDto) => rerender(
    <MemoryRouter>
      <WeatherHomePage site={site} onSelectZone={vi.fn()} />
    </MemoryRouter>,
  )

  it('shows no Updated line or earlier link when the new forecast is not later (retraction or backward jump)', () => {
    const { rerender } = renderPage(withForecast('2026-12-02T05:00:00.0000000-06:00', '/weather/weather-desk/a'))
    show(rerender, withForecast('2026-12-02T08:00:00.0000000-06:00', '/weather/weather-desk/b'))
    expect(screen.getByTestId('weather-forecast-updated')).toBeInTheDocument()
    // B is retracted: the server falls back to A (earlier instant).
    show(rerender, withForecast('2026-12-02T05:00:00.0000000-06:00', '/weather/weather-desk/a'))
    expect(screen.queryByTestId('weather-forecast-updated')).toBeNull()
    expect(screen.queryByTestId('weather-forecast-earlier')).toBeNull()
  })

  it('compares the two instant formats as instants, not strings', () => {
    // 13:00Z (offset form) is EARLIER than 14:00Z even though "13:..." sorts the same either way.
    const { rerender } = renderPage(withForecast('2026-12-02T14:00:00Z', '/weather/weather-desk/a'))
    show(rerender, withForecast('2026-12-02T07:30:00.0000000-06:00', '/weather/weather-desk/b'))
    expect(screen.queryByTestId('weather-forecast-updated')).toBeNull()
    show(rerender, withForecast('2026-12-02T09:30:00.0000000-06:00', '/weather/weather-desk/c'))
    expect(screen.getByTestId('weather-forecast-updated')).toBeInTheDocument()
  })
})

describe('AC New alerts are announced once, politely', () => {
  it('announces a newly arrived alert once, never the baseline, never a repeat', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] })
    const base: WeatherSiteDto = { ...WEATHER_SITE_FIXTURE, products: [] }
    const { rerender } = renderPage(base)
    const region = screen.getByTestId('live-region-announcer')
    expect(region).toHaveAttribute('aria-live', 'polite')
    expect(region).toHaveTextContent('')
    const withAlert: WeatherSiteDto = {
      ...WEATHER_SITE_FIXTURE,
      products: [WEATHER_SITE_WATCH_PRODUCT],
    }
    const again = (site: WeatherSiteDto) => rerender(
      <MemoryRouter>
        <WeatherHomePage site={site} onSelectZone={vi.fn()} />
      </MemoryRouter>,
    )
    again(withAlert)
    act(() => {
      vi.advanceTimersByTime(100)
    })
    expect(region.textContent?.trim()).toBe('1 new alert')
    // The same alert returned by a refetch (and leaving and returning) is not announced again.
    again({ ...withAlert, products: [] })
    again(withAlert)
    act(() => {
      vi.advanceTimersByTime(10_000)
    })
    expect(region.textContent?.trim()).toBe('1 new alert')
  })
})

describe('AC Scenario time and look: static rules', () => {
  const FILES = [
    'features/weather/pages/WeatherHomePage.tsx',
    'features/weather/pages/WeatherSiteContainer.tsx',
    'features/weather/hooks/useWeatherSiteLive.ts',
    'features/weather/components/site/AlertsPanel.tsx',
    'features/weather/components/site/CurrentConditions.tsx',
    'features/weather/components/site/ForecastPeriods.tsx',
    'features/weather/components/site/ZoneSelector.tsx',
    'features/weather/components/site/alertsModel.ts',
  ]
  it.each(FILES)('%s never reads the wall clock', file => {
    const code = readSrcFile(file).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')
    expect(code).not.toMatch(/\bDate\s*\.\s*now|\bnew\s+Date\b|toLocale|Intl\.DateTimeFormat/)
    expect(code).not.toMatch(/@\/theme|@mui\/|dangerouslySetInnerHTML/)
  })
})
