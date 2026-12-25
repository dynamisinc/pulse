/**
 * Weather story 10 (#761): the widget tile and `useWeatherSummary`. The transport is a spy that
 * plays the server, so "what is in force" is whatever the server last answered.
 */

import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react'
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
  WEATHER_SUMMARY_PENDING_FIXTURE,
  WEATHER_SUMMARY_QUIET_FIXTURE,
  type WeatherSummaryDto,
} from '../contract'
import { groupAlerts } from '../components/site/alertsModel'
import { rememberZone, resetZoneMemory } from '../hooks/weatherZoneMemory'
import { fetchWeatherSite, fetchWeatherSummary } from '../services'
import {
  useWeatherSummary,
  WeatherWidgetTile,
  WEATHER_SUMMARY_REVALIDATE_MS,
  WEATHER_WIDGET_TEST_IDS as IDS,
  type WeatherWidgetTileProps,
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
  resetZoneMemory()
})

type MountProps = Pick<WeatherWidgetTileProps, 'zone' | 'size' | 'onStatus'>

function mount(props: MountProps = {}, client?: QueryClient) {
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
  return { ...view, emit, queryClient, connection, frames }
}

const weatherItem = contentSummary({ channelId: 'weather', kind: 'weather_product' })
const retraction = retractedFrame({ id: 'x', channelId: 'weather', permalink: PERMALINK })
const headline = () => screen.queryByTestId(IDS.headline)

describe('AC forecast tile (no active alert)', () => {
  it('shows zone, temperature, condition, "No active alerts for {zone}"', async () => {
    answer = CALM
    mount()
    const tile = await screen.findByTestId(IDS.forecast)
    expect(within(tile).getByTestId(IDS.zone)).toHaveTextContent('Northern Kestrel County')
    expect(within(tile).getByTestId(IDS.temperature)).toHaveTextContent('60°F')
    const condition = within(tile).getByTestId('weather-condition')
    expect(condition).toHaveTextContent('Partly Cloudy')
    expect(condition.querySelector('svg')).not.toBeNull()
    expect(within(tile).getByTestId(IDS.noAlerts))
      .toHaveTextContent('No active alerts for Northern Kestrel County')
    expect(screen.queryByTestId(IDS.warning)).toBeNull()
  })

  it('the site link opens the zone the tile names, not the remembered one', async () => {
    rememberZone('ex-1', 'harbor-point')
    answer = CALM
    mount()
    const tile = await screen.findByTestId(IDS.forecast)
    expect(within(tile).getByRole('link', { name: 'Weather for Northern Kestrel County' }))
      .toHaveAttribute('href', '/weather/zones/kestrel-county-north')
  })

  it('a zone with no forecast says so, and sends only the zone slug (XC-001)', async () => {
    answer = WEATHER_SUMMARY_QUIET_FIXTURE
    mount({ zone: 'harbor-point' })
    expect(await screen.findByTestId(IDS.forecast)).toHaveTextContent('No current conditions')
    expect(calls[0]).toEqual({ zone: 'harbor-point' })
    expect(screen.getByTestId(IDS.link)).toHaveAttribute('href', '/weather/zones/harbor-point')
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
    expect(screen.getByTestId(IDS.count))
      .toHaveTextContent(/^4 alerts in effect or pending$/)
    expect(screen.queryByTestId(IDS.pending)).toBeNull()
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
    expect(screen.getByTestId(IDS.count)).toHaveTextContent(/^1 alert in effect or pending$/)
  })

  it.each<['standard' | 'display']>([['standard'], ['display']])(
    'a pending top shows the warning face with PENDING and a clock, no countdown (%s)',
    async size => {
      answer = WEATHER_SUMMARY_PENDING_FIXTURE
      mount({ size })
      const tile = await screen.findByTestId(IDS.warning)
      const pending = within(tile).getByTestId(IDS.pending)
      expect(pending).toHaveTextContent(/^PENDING$/)
      expect(pending.querySelector('svg[data-icon="clock"]')).not.toBeNull()
      expect(tile).not.toHaveTextContent(/active|EFFECTIVE IN/i)
      expect(headline()?.textContent).toBe(WEATHER_SUMMARY_PENDING_FIXTURE.top?.headline)
      expect(screen.queryByTestId(IDS.forecast)).toBeNull()
    },
  )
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

  it('several retractions in one batch drop the headline and read once', async () => {
    const view = mount()
    await screen.findByTestId(IDS.warning)
    await waitFor(() => expect(view.queryClient.isFetching()).toBe(0))
    const region = screen.getByTestId(IDS.tile)
    const before = calls.length
    const next = deferred<WeatherSummaryDto>()
    answer = next.promise
    act(() => {
      for (const id of ['a', 'b', 'c', 'd']) {
        view.connection.emit('ContentRetracted', { ...retraction, id })
      }
      view.frames.tick()
    })
    // Dropped by the first retraction, before any answer.
    await waitFor(() => expect(screen.queryByText(HEADLINE)).toBeNull())
    expect(region).toBeEmptyDOMElement()
    await act(async () => next.resolve(CALM))
    expect(await screen.findByTestId(IDS.forecast)).toBeInTheDocument()
    await waitFor(() => expect(view.queryClient.isFetching()).toBe(0))
    expect(calls.length).toBe(before + 1)
    // The next batch drops and reads again.
    view.emit('ContentRetracted', retraction)
    await waitFor(() => expect(calls.length).toBe(before + 2))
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

  it('a later failed read empties the tile but keeps its live region; display keeps none', async () => {
    const view = mount()
    const kiosk = mount({ size: 'display' })
    await waitFor(() => expect(screen.getAllByTestId(IDS.warning)).toHaveLength(2))
    const region = within(view.container).getByTestId(IDS.tile)
    answer = { bad: true }
    view.emit('ContentPublished', weatherItem)
    kiosk.emit('ContentPublished', weatherItem)
    await waitFor(() => expect(view.queryClient.isFetching()).toBe(0))
    await waitFor(() => expect(kiosk.container).toBeEmptyDOMElement())
    await waitFor(() => expect(region).toBeEmptyDOMElement())
    expect(region).toBeInTheDocument()
    expect(region).toHaveAttribute('aria-live', 'polite')

    // The warning that comes back is inserted into the region that was already there.
    answer = WEATHER_SUMMARY_FIXTURE
    await new Promise(resolve => setTimeout(resolve, 2100)) // clear the burst window
    view.emit('ContentPublished', weatherItem)
    expect(await within(region).findByTestId(IDS.warning)).toBeInTheDocument()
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

describe('host status and cleanup', () => {
  it('onStatus reports each change once, so a host can hide its frame', async () => {
    const onStatus = vi.fn()
    const view = mount({ onStatus })
    await screen.findByTestId(IDS.warning)
    answer = 'error'
    view.emit('ContentPublished', weatherItem)
    await waitFor(() => expect(onStatus).toHaveBeenLastCalledWith('error', undefined))
    const reported = onStatus.mock.calls.map(call => call[0] as string)
    // StrictMode re-runs the mount effect; after that, changes only.
    expect(reported.filter((status, i) => status !== reported[i - 1]))
      .toEqual(['loading', 'ready', 'error'])
    expect(reported.filter(status => status !== 'loading')).toEqual(['ready', 'error'])
  })

  it('onStatus names the zone shown, only while ready', async () => {
    const onStatus = vi.fn()
    const view = mount({ onStatus })
    await waitFor(() => expect(onStatus)
      .toHaveBeenLastCalledWith('ready', WEATHER_SUMMARY_FIXTURE.zone.slug))
    expect(onStatus).toHaveBeenNthCalledWith(1, 'loading', undefined)
    answer = 'error'
    view.emit('ContentPublished', weatherItem)
    await waitFor(() => expect(onStatus).toHaveBeenLastCalledWith('error', undefined))
  })

  it('an inconsistent body is an error with an Error', async () => {
    answer = { ...CALM, activeAlertCount: 2 }
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { result } = renderHook(() => useWeatherSummary(), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    })
    await waitFor(() => expect(result.current.status).toBe('error'))
    expect(result.current.error?.message).toMatch(/disagree/)
    expect(result.current.summary).toBeUndefined()
  })

  it('unmounted, neither the timer nor AlertsChanged reads again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const view = mount()
    await screen.findByTestId(IDS.warning)
    view.unmount()
    const before = calls.length
    await act(() => vi.advanceTimersByTimeAsync(WEATHER_SUMMARY_REVALIDATE_MS * 2))
    view.emit('AlertsChanged', { alerts: [] })
    await act(() => vi.advanceTimersByTimeAsync(5_000))
    expect(calls.length).toBe(before)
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
  it('counts the site\'s current group, and top is one of its most severe', async () => {
    vi.restoreAllMocks() // the real mock adapter for both routes
    const site = await fetchWeatherSite()
    const widget = await fetchWeatherSummary()
    if (site.status !== 'found' || widget.status !== 'found') throw new Error('no fixtures')
    const { current } = groupAlerts(WEATHER_SITE_FIXTURE.products, new Date(WEATHER_SITE_NOW))
    expect(current.map(entry => entry.displayState)).toContain('pending')
    expect(widget.data.activeAlertCount).toBe(current.length)
    expect(widget.data.activeWarningCount)
      .toBe(current.filter(e => e.source.summary.payload.productType === 'warning').length)

    const rank = { warning: 0, watch: 1, advisory: 2 } as const
    const top = current.find(e => e.source.summary.permalink === widget.data.top?.permalink)
    if (top === undefined) throw new Error('top is not in the site\'s current group')
    expect(widget.data.top?.headline).toBe(top.source.summary.headline)
    expect(rank[top.source.summary.payload.productType])
      .toBe(Math.min(...current.map(e => rank[e.source.summary.payload.productType])))
  })
})
