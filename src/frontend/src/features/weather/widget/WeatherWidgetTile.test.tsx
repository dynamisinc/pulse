/**
 * Weather story 10 (#761): the widget tile and `useWeatherSummary`. The transport is a spy that
 * plays the server, so "what is in force" is whatever the server last answered.
 */

import { act, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AxiosResponse } from 'axios'
import { resetExerciseClock, setExerciseClock } from '@/core/clock'
import { api } from '@/core/services/api'
import {
  axiosError,
  deferred,
  FakeConnection,
  manualFrames,
  retractedFrame,
  revisedFrame,
  summary as contentSummary,
} from '@/features/channels/data/dataTestUtils'
import { seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import { readSrcFile } from '@/test/readSource'
import {
  WEATHER_SITE_FIXTURE,
  WEATHER_SITE_NOW,
  WEATHER_SITE_WARNING_PRODUCT,
  WEATHER_SUMMARY_FIXTURE,
  WEATHER_SUMMARY_QUIET_FIXTURE,
  type WeatherSummaryDto,
} from '../contract'
import { groupAlerts } from '../components/site/alertsModel'
import { fetchWeatherSite, fetchWeatherSummary } from '../services'
import {
  WeatherWidgetTile,
  WEATHER_SUMMARY_REVALIDATE_MS,
  WEATHER_WIDGET_TEST_IDS as IDS,
} from '../index'

vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'America/Chicago' }),
  useOptionalExerciseContext: () => undefined,
}))

const HEADLINE = WEATHER_SITE_WARNING_PRODUCT.summary.headline
const PERMALINK = WEATHER_SITE_WARNING_PRODUCT.summary.permalink
const TOP = { headline: HEADLINE, permalink: PERMALINK, productType: 'warning' } as const
const CALM: WeatherSummaryDto = {
  ...WEATHER_SUMMARY_FIXTURE,
  activeWarningCount: 0,
  activeAlertCount: 0,
  top: null,
}

type Answer = WeatherSummaryDto | 'not-found' | 'error' | { bad: true } | Promise<unknown>
let answer: Answer
let calls: unknown[]

beforeEach(() => {
  answer = WEATHER_SUMMARY_FIXTURE
  calls = []
  vi.spyOn(api, 'get').mockImplementation((async (url: string, config?: { params?: unknown }) => {
    if (url !== '/weather/summary') throw new Error(`unexpected GET ${url}`)
    calls.push(config?.params)
    if (calls.length > 40) throw new Error('runaway summary read loop')
    const now = await answer
    if (now === 'not-found') throw axiosError(404)
    if (now === 'error') throw axiosError(500)
    return { data: structuredClone(now), status: 200 } as AxiosResponse
  }) as unknown as typeof api.get)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  resetExerciseClock()
})

function mount(props: { zone?: string; size?: 'standard' | 'display' } = {}, client?: QueryClient) {
  const connection = new FakeConnection()
  const frames = manualFrames()
  const stream = { connection, scheduleFrame: frames.scheduleFrame }
  const queryClient = client ?? new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
  })
  const view = render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <WeatherWidgetTile {...props} stream={stream} />
        </MemoryRouter>
      </QueryClientProvider>
    </StrictMode>,
  )
  const emit = (event: string, payload: unknown) => act(() => {
    connection.emit(event, payload)
    frames.tick()
  })
  return { ...view, emit, queryClient }
}

const weatherItem = contentSummary({ channelId: 'weather', kind: 'weather_product' })
const retraction = retractedFrame({ id: 'x', channelId: 'weather', permalink: PERMALINK })
const headline = () => screen.queryByTestId(IDS.headline)

describe('AC forecast tile (no active alert)', () => {
  it('shows zone, temperature, condition icon and text, "No active alerts" and /weather', async () => {
    answer = CALM
    mount()
    const tile = await screen.findByTestId(IDS.forecast)
    expect(within(tile).getByTestId(IDS.zone)).toHaveTextContent('Northern Kestrel County')
    expect(within(tile).getByTestId(IDS.temperature)).toHaveTextContent('60°F')
    const condition = within(tile).getByTestId('weather-condition')
    expect(condition).toHaveTextContent('Partly Cloudy')
    expect(condition.querySelector('svg')).not.toBeNull()
    expect(within(tile).getByTestId(IDS.noAlerts)).toHaveTextContent('No active alerts')
    expect(within(tile).getByRole('link')).toHaveAttribute('href', '/weather')
    expect(screen.queryByTestId(IDS.warning)).toBeNull()
  })

  it('a zone with no forecast says so, and sends only the zone slug (XC-001)', async () => {
    answer = WEATHER_SUMMARY_QUIET_FIXTURE
    mount({ zone: 'harbor-point' })
    expect(await screen.findByTestId(IDS.forecast)).toHaveTextContent('No current conditions')
    expect(calls[0]).toEqual({ zone: 'harbor-point' })
    expect(JSON.stringify(calls)).not.toContain('ex-1')
  })
})

describe('AC warning tile (D4-010)', () => {
  it('chip icon + word, headline verbatim linked to the permalink, count in words', async () => {
    const raw = 'TORNADO  Warning: take cover NOW <b>&amp;</b>'
    answer = { ...WEATHER_SUMMARY_FIXTURE, top: { ...TOP, headline: raw } }
    mount()
    const tile = await screen.findByTestId(IDS.warning)
    const chip = within(tile).getByTestId('weather-severity-chip')
    expect(chip).toHaveTextContent('WARNING')
    expect(chip.querySelector('svg')).not.toBeNull()
    expect(headline()?.textContent).toBe(raw)
    expect(headline()).toHaveAttribute('href', PERMALINK)
    expect(tile.querySelector('b')).toBeNull()
    expect(screen.getByTestId(IDS.count)).toHaveTextContent('3 active alerts')
    expect(screen.queryByTestId(IDS.forecast)).toBeNull()
  })

  it('a watch uses the watch chip; one alert reads in the singular', async () => {
    answer = {
      ...WEATHER_SUMMARY_FIXTURE,
      activeWarningCount: 0,
      activeAlertCount: 1,
      top: { headline: 'Flood Watch', permalink: PERMALINK, productType: 'watch' },
    }
    mount()
    expect(await screen.findByTestId('weather-severity-chip')).toHaveTextContent('WATCH')
    expect(screen.getByTestId(IDS.count)).toHaveTextContent(/^1 active alert$/)
  })
})

describe('AC live refetch', () => {
  it.each([
    ['ContentPublished', weatherItem],
    ['ContentRevised', revisedFrame(weatherItem)],
    ['AlertsChanged', { alerts: [] }],
  ])('%s swaps the warning tile back to the forecast tile', async (event, payload) => {
    const view = mount()
    await screen.findByTestId(IDS.warning)
    answer = CALM
    view.emit(event, payload)
    expect(await screen.findByTestId(IDS.forecast)).toBeInTheDocument()
  })

  it('another channel\'s content frame reads nothing', async () => {
    const view = mount()
    await screen.findByTestId(IDS.warning)
    const before = calls.length
    view.emit('ContentPublished', contentSummary({ channelId: 'news' }))
    await act(() => new Promise(resolve => setTimeout(resolve, 50)))
    expect(calls.length).toBe(before)
  })

  it('a retraction drops the headline before the new answer lands; the live region stays', async () => {
    const view = mount()
    await screen.findByTestId(IDS.warning)
    const region = screen.getByTestId(IDS.tile)
    const next = deferred<WeatherSummaryDto>()
    answer = next.promise
    view.emit('ContentRetracted', retraction)
    await waitFor(() => expect(screen.queryByText(HEADLINE)).toBeNull())
    expect(screen.getByTestId(IDS.tile)).toBe(region)
    expect(region).toBeEmptyDOMElement()
    await act(async () => next.resolve(CALM))
    expect(await screen.findByTestId(IDS.forecast)).toBeInTheDocument()
    expect(screen.getByTestId(IDS.tile)).toBe(region)
  })

  it('a scenario clock change reads again', async () => {
    const listeners = new Set<() => void>()
    setExerciseClock({
      scenarioNow: () => new Date(Date.parse(WEATHER_SITE_NOW)),
      subscribe: fn => {
        listeners.add(fn)
        return () => listeners.delete(fn)
      },
    })
    mount()
    await screen.findByTestId(IDS.warning)
    answer = CALM
    act(() => {
      for (const notify of [...listeners]) notify()
    })
    expect(await screen.findByTestId(IDS.forecast)).toBeInTheDocument()
  })

  it('an expiry with no frame at all is picked up by the periodic read', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    mount()
    await screen.findByTestId(IDS.warning)
    answer = CALM
    await act(() => vi.advanceTimersByTimeAsync(WEATHER_SUMMARY_REVALIDATE_MS + 100))
    expect(await screen.findByTestId(IDS.forecast)).toBeInTheDocument()
  })
})

describe('AC fail closed', () => {
  it.each<[string, Answer]>([
    ['a malformed body', { bad: true }],
    ['a server error', 'error'],
    ['a bare 404', 'not-found'],
    ['alerts counted with no top', { ...CALM, activeAlertCount: 2 }],
    ['a top with nothing counted', { ...CALM, top: TOP }],
  ])('%s renders nothing', async (_name, bad) => {
    answer = bad
    const view = mount()
    await waitFor(() => expect(view.queryClient.isFetching()).toBe(0))
    await act(() => new Promise(resolve => setTimeout(resolve, 20)))
    expect(view.container).toBeEmptyDOMElement()
  })

  it('a later malformed read removes the tile, even with a good body cached', async () => {
    const view = mount()
    await screen.findByTestId(IDS.warning)
    answer = { bad: true }
    view.emit('ContentPublished', weatherItem)
    await waitFor(() => expect(view.container).toBeEmptyDOMElement())
  })

  it('a cached warning is never shown before this mount has its own answer', async () => {
    const options = { queries: { retry: false, staleTime: 60_000 } }
    const client = new QueryClient({ defaultOptions: options })
    const first = mount({}, client)
    await screen.findByTestId(IDS.warning)
    first.unmount()
    const next = deferred<WeatherSummaryDto>()
    answer = next.promise
    const second = mount({}, client)
    expect(second.container).toBeEmptyDOMElement()
    await act(async () => next.resolve(CALM))
    expect(await screen.findByTestId(IDS.forecast)).toBeInTheDocument()
    expect(screen.queryByText(HEADLINE)).toBeNull()
  })
})

describe('AC display size (kiosk) and accessibility', () => {
  it('standard is the default and is a polite live region', async () => {
    mount()
    await screen.findByTestId(IDS.warning)
    expect(screen.getByTestId(IDS.tile)).toHaveAttribute('data-size', 'standard')
    expect(screen.getByTestId(IDS.tile)).toHaveAttribute('aria-live', 'polite')
  })

  it.each<[string, WeatherSummaryDto, string]>([
    ['warning', WEATHER_SUMMARY_FIXTURE, IDS.warning],
    ['forecast', CALM, IDS.forecast],
  ])('display %s tile: no link, nothing focusable, no live region', async (_n, body, id) => {
    answer = body
    const view = mount({ size: 'display' })
    await screen.findByTestId(id)
    expect(view.container.querySelector('a, button, input, select, textarea, [tabindex]')).toBeNull()
    expect(view.container.querySelector('[aria-live], [role="status"], [role="alert"]')).toBeNull()
    if (body.top) {
      expect(headline()?.textContent).toBe(HEADLINE)
      expect(screen.getByTestId('weather-severity-chip')).toHaveTextContent('WARNING')
    }
  })

  it.each<['standard' | 'display', WeatherSummaryDto]>([
    ['standard', WEATHER_SUMMARY_FIXTURE],
    ['standard', CALM],
    ['display', WEATHER_SUMMARY_FIXTURE],
  ])('axe is clean (%s)', async (size, body) => {
    answer = body
    const view = mount({ size })
    await screen.findByTestId(IDS.tile)
    expect(await seriousAxeViolations(view.container)).toEqual([])
  })

  it('the stylesheet: full width, 44 px links, skin variables with Weather Desk fallbacks', () => {
    const css = readSrcFile('features/weather/widget/WeatherWidgetTile.module.css')
    expect(css).toMatch(/\.tile \{[^}]*width: 100%/)
    expect(css).toMatch(/\.link \{[^}]*min-height: 44px/)
    expect(css).toContain('var(--pulse-skin-surface, #f0f3f6)')
    expect(css).toContain('var(--pulse-skin-text, #1b2733)')
    expect(css).toContain('var(--pulse-skin-link, #1a4480)')
  })
})

describe('agreement with the site (same fixtures, both reads)', () => {
  it('the summary counts and top are the site\'s ACTIVE current alerts', async () => {
    vi.restoreAllMocks() // the real mock adapter for both routes
    const site = await fetchWeatherSite()
    const widget = await fetchWeatherSummary()
    if (site.status !== 'found' || widget.status !== 'found') throw new Error('no fixtures')
    const active = groupAlerts(WEATHER_SITE_FIXTURE.products, new Date(WEATHER_SITE_NOW))
      .current.filter(entry => entry.displayState === 'active')
    expect(widget.data.activeAlertCount).toBe(active.length)
    expect(widget.data.top?.headline).toBe(active[0]?.source.summary.headline)
    expect(widget.data.top?.permalink).toBe(active[0]?.source.summary.permalink)
  })
})
