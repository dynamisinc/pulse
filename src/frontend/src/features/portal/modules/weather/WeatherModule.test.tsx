/**
 * Story 12 (#776): the portal's Weather mount, through `PortalLayout`, against weather story 10's
 * fixtures. The transport is a spy that plays the server.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { AxiosResponse } from 'axios'
import { StrictMode } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/core/services/api'
import {
  axiosError,
  deferred,
  FakeConnection,
  manualFrames,
  retractedFrame,
  summary as contentSummary,
} from '@/features/channels/data/dataTestUtils'
import { seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import {
  weatherZonePath,
  WEATHER_WIDGET_TEST_IDS as IDS,
} from '@/features/weather'
import {
  WEATHER_SITE_WARNING_PRODUCT,
  WEATHER_SUMMARY_FIXTURE,
  type WeatherSummaryDto,
} from '@/features/weather/contract'
import {
  createPortalModuleRegistry,
  listPortalModules,
  PortalFrameEnvironmentProvider,
  PortalLayout,
  type PortalModuleProps,
} from '../../layout'
import { renderPortalSubset } from '../../layout/testing'
import { weatherRegistration } from './register'
import { WeatherModule, WEATHER_MODULE_STALL_MS } from './WeatherModule'

vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'America/Chicago' }),
  useOptionalExerciseContext: () => undefined,
}))

const HEADLINE = WEATHER_SITE_WARNING_PRODUCT.summary.headline
const PERMALINK = WEATHER_SITE_WARNING_PRODUCT.summary.permalink
const ZONE = WEATHER_SUMMARY_FIXTURE.zone
const ZONE_PATH = weatherZonePath(ZONE.slug)
const CALM: WeatherSummaryDto = {
  ...WEATHER_SUMMARY_FIXTURE,
  activeWarningCount: 0,
  activeAlertCount: 0,
  top: null,
}

type Answer = WeatherSummaryDto | 'not-found' | 'error' | { bad: true } | '' | Promise<unknown>
let answer: Answer
let reads: number

beforeEach(() => {
  answer = CALM
  reads = 0
  vi.spyOn(api, 'get').mockImplementation((async (url: string) => {
    if (url !== '/weather/summary') throw new Error(`unexpected GET ${url}`)
    reads += 1
    if (reads > 40) throw new Error('runaway summary read loop')
    const now = await answer
    if (now === 'not-found') throw axiosError(404)
    if (now === 'error') throw axiosError(500)
    return { data: structuredClone(now), status: 200 } as AxiosResponse
  }) as unknown as typeof api.get)
})
afterEach(() => {
  // Spies first: one laid over a fake timer would otherwise put the fake back.
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function mount(enabled: readonly string[] = ['weather']) {
  const connection = new FakeConnection()
  const frames = manualFrames()
  const stream = { connection, scheduleFrame: frames.scheduleFrame }
  const registry = createPortalModuleRegistry()
  registry.register({
    ...weatherRegistration,
    Component: (props: PortalModuleProps) => <WeatherModule {...props} stream={stream} />,
  })
  const trackClick = vi.fn()
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const view = render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <PortalFrameEnvironmentProvider
            value={{
              isChannelEnabled: id => enabled.includes(id),
              channelsKnown: true,
              trackClick,
            }}
          >
            <PortalLayout
              layoutKey="anchor"
              modules={[{ id: 'weather', channelId: 'weather' }]}
              registry={registry}
            />
          </PortalFrameEnvironmentProvider>
        </MemoryRouter>
      </QueryClientProvider>
    </StrictMode>,
  )
  const emit = (event: string, payload: unknown) => act(() => {
    connection.emit(event, payload)
    frames.tick()
  })
  return { ...view, emit, queryClient, trackClick }
}

const weatherItem = contentSummary({ channelId: 'weather', kind: 'weather_product' })
const retraction = retractedFrame({ id: 'x', channelId: 'weather', permalink: PERMALINK })
const module = () => screen.queryByRole('region', { name: 'Weather' })
const seeAll = () => screen.queryByRole('link', { name: 'See all Weather' })
const settled = async (client: QueryClient) => {
  await waitFor(() => expect(client.isFetching()).toBe(0))
  await act(() => new Promise(resolve => setTimeout(resolve, 20)))
}

describe('AC mount', () => {
  it('registers weather in the rail, from the weather channel', () => {
    expect(listPortalModules()).toContainEqual(expect.objectContaining({
      id: 'weather', channelId: 'weather', region: 'rail', order: 40, Component: WeatherModule,
    }))
  })

  it('frames the standard tile under "Weather", "See all" opening the tile\'s zone page', async () => {
    const view = mount()
    const tile = await screen.findByTestId(IDS.tile)
    await waitFor(() => expect(seeAll()).not.toBeNull())
    expect(screen.getByRole('heading', { level: 2, name: 'Weather' })).toBeInTheDocument()
    expect(module()).toContainElement(tile)
    expect(tile).toHaveAttribute('data-size', 'standard')
    expect(tile.closest('[data-portal-region]')).toHaveAttribute('data-portal-region', 'rail')
    expect(seeAll()).toHaveAttribute('href', ZONE_PATH)
    expect(view.container.querySelector('a[href="/weather"]')).toBeNull()
    expect(reads).toBeGreaterThan(0)
  })

  it('shows the heading over a skeleton until the first answer', async () => {
    const next = deferred<WeatherSummaryDto>()
    answer = next.promise
    mount()
    expect(module()).toHaveAttribute('data-status', 'loading')
    expect(screen.getByTestId('module-loading')).toBeInTheDocument()
    expect(seeAll()).toBeNull()
    await act(async () => next.resolve(CALM))
    expect(await screen.findByTestId(IDS.forecast)).toBeVisible()
  })
})

describe('AC forecast to warning swap', () => {
  it('forecast, then the verbatim warning on ContentPublished, then forecast on cancel', async () => {
    const view = mount()
    const forecast = await screen.findByTestId(IDS.forecast)
    expect(within(forecast).getByTestId(IDS.zone)).toHaveTextContent(ZONE.name)
    expect(within(forecast).getByTestId(IDS.temperature)).toHaveTextContent('60°F')
    expect(within(forecast).getByTestId('weather-condition')).toHaveTextContent('Partly Cloudy')
    const tile = screen.getByTestId(IDS.tile)

    answer = WEATHER_SUMMARY_FIXTURE
    view.emit('ContentPublished', weatherItem)
    const headline = await screen.findByTestId(IDS.headline)
    expect(headline.textContent).toBe(HEADLINE)
    expect(headline).toHaveAttribute('href', PERMALINK)
    expect(screen.queryByTestId(IDS.forecast)).toBeNull()
    expect(seeAll()).toHaveAttribute('href', ZONE_PATH)

    // Cancelled: the headline drops at once, the frame and live region stay for the new answer.
    const next = deferred<WeatherSummaryDto>()
    answer = next.promise
    view.emit('ContentRetracted', retraction)
    await waitFor(() => expect(screen.queryByText(HEADLINE)).toBeNull())
    expect(module()).toHaveAttribute('data-status', 'ready')
    expect(screen.queryByTestId('module-loading')).toBeNull()
    await act(async () => next.resolve(CALM))
    expect(await screen.findByTestId(IDS.forecast)).toBeVisible()
    expect(screen.getByTestId(IDS.tile)).toBe(tile)
  })

  it('swaps back on expiry, which arrives as AlertsChanged with no weather frame', async () => {
    answer = WEATHER_SUMMARY_FIXTURE
    const view = mount()
    await screen.findByTestId(IDS.warning)
    answer = CALM
    view.emit('AlertsChanged', { alerts: [] })
    expect(await screen.findByTestId(IDS.forecast)).toBeInTheDocument()
  })
})

it('"See all" follows the zone when a later read names another', async () => {
  const view = mount()
  await waitFor(() => expect(seeAll()).toHaveAttribute('href', ZONE_PATH))
  answer = { ...CALM, zone: { ...ZONE, slug: 'harbor-point', name: 'Harbor Point' } }
  view.emit('ContentPublished', weatherItem)
  await waitFor(() => expect(seeAll())
    .toHaveAttribute('href', weatherZonePath('harbor-point')))
  expect(screen.getByTestId(IDS.zone)).toHaveTextContent('Harbor Point')
})

describe('a re-read that stalls after a retraction', () => {
  const advance = (ms: number) => act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })

  /** A ready module, then fake timers and a retraction whose re-read does not answer. */
  async function retract() {
    answer = WEATHER_SUMMARY_FIXTURE
    const view = mount()
    await screen.findByTestId(IDS.warning)
    await waitFor(() => expect(seeAll()).not.toBeNull())
    vi.useFakeTimers()
    const next = deferred<WeatherSummaryDto>()
    answer = next.promise
    view.emit('ContentRetracted', retraction)
    await advance(1)
    expect(screen.queryByText(HEADLINE)).toBeNull()
    return { ...view, next }
  }

  const rail = (view: { container: HTMLElement }) =>
    view.container.querySelector('[data-portal-region="rail"]')

  it('keeps the first-read skeleton past 8 s', async () => {
    vi.useFakeTimers()
    answer = deferred<WeatherSummaryDto>().promise
    mount()
    await advance(10_000)
    expect(module()).toHaveAttribute('data-status', 'loading')
    expect(screen.getByTestId('module-loading')).toBeInTheDocument()
  })

  it('stays for 7.9 s, hides at 8 s with the tile mounted, and returns on ready', async () => {
    const view = await retract()
    const tile = screen.getByTestId(IDS.tile)
    await advance(7_899)
    expect(module()).not.toBeNull()
    await advance(101)
    expect(module()).toBeNull()
    expect(seeAll()).toBeNull()
    expect(screen.getByTestId(IDS.tile)).toBe(tile)
    expect(rail(view)).not.toBeVisible()
    expect(screen.queryByText(HEADLINE)).toBeNull()
    await act(async () => view.next.resolve(CALM))
    await advance(1)
    expect(module()).not.toBeNull()
    expect(screen.getByTestId(IDS.forecast)).toBeVisible()
    expect(screen.getByTestId(IDS.tile)).toBe(tile)
    expect(rail(view)).toBeVisible()
    expect(screen.queryByText(HEADLINE)).toBeNull()
  })

  it('a read that settles in time cancels the hide', async () => {
    const view = await retract()
    await advance(5_000)
    await act(async () => view.next.resolve(CALM))
    await advance(10_000)
    expect(module()).not.toBeNull()
  })

  it('clears its timer on unmount', async () => {
    answer = WEATHER_SUMMARY_FIXTURE
    const view = mount()
    await screen.findByTestId(IDS.warning)
    await waitFor(() => expect(seeAll()).not.toBeNull())
    vi.useFakeTimers()
    const set = vi.spyOn(globalThis, 'setTimeout')
    const clear = vi.spyOn(globalThis, 'clearTimeout')
    answer = new Promise(() => {})
    view.emit('ContentRetracted', retraction)
    await advance(1)
    const index = set.mock.calls.map(call => call[1]).lastIndexOf(WEATHER_MODULE_STALL_MS)
    expect(index).toBeGreaterThanOrEqual(0)
    const timer = set.mock.results[index]?.value as unknown
    view.unmount()
    expect(clear).toHaveBeenCalledWith(timer)
  })
})

describe('AC fail closed', () => {
  it.each<[string, Answer]>([
    ['a malformed summary', { bad: true }],
    ['an empty body', ''],
    ['a server error', 'error'],
    ['a 404', 'not-found'],
  ])('%s hides the whole module and collapses the rail', async (_name, bad) => {
    answer = bad
    const view = mount()
    await settled(view.queryClient)
    expect(module()).toBeNull()
    expect(screen.queryByRole('heading')).toBeNull()
    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.queryByTestId(IDS.tile)).toBeNull()
    expect(screen.getByTestId('portal-layout-grid')).not.toBeVisible()
  })

  it('a later failed read hides it, and the next good one brings it back', async () => {
    answer = WEATHER_SUMMARY_FIXTURE
    const view = mount()
    await screen.findByTestId(IDS.warning)
    answer = 'error'
    view.emit('ContentPublished', weatherItem)
    await waitFor(() => expect(module()).toBeNull())
    expect(screen.queryByText(HEADLINE)).toBeNull()
    expect(screen.queryByRole('heading')).toBeNull()
    answer = CALM
    await new Promise(resolve => setTimeout(resolve, 2100)) // clear the burst window
    view.emit('ContentPublished', weatherItem)
    await waitFor(() => expect(module()).not.toBeNull())
    expect(screen.getByTestId(IDS.forecast)).toBeVisible()
  })

  it('hides alone: another rail module keeps the rail', async () => {
    answer = 'error'
    const view = renderPortalSubset(['weather', 'trending'], {
      registrations: [weatherRegistration],
    })
    await waitFor(() => expect(module()).toBeNull())
    expect(screen.queryByRole('heading', { name: 'Weather' })).toBeNull()
    expect(screen.getByRole('heading', { name: 'Trending' })).toBeVisible()
    expect(view.container.querySelector('[data-portal-region="rail"]')).toBeVisible()
  })

  it('with weather disabled mounts nothing and reads nothing', async () => {
    const view = mount(['news'])
    await settled(view.queryClient)
    expect(module()).toBeNull()
    expect(screen.queryByTestId(IDS.tile)).toBeNull()
    expect(screen.queryByRole('link')).toBeNull()
    expect(reads).toBe(0)
  })
})

describe('AC no double announcement', () => {
  it.each<[string, WeatherSummaryDto]>([['forecast', CALM], ['warning', WEATHER_SUMMARY_FIXTURE]])(
    'the tile\'s polite region is the only one (%s)',
    async (_name, body) => {
      answer = body
      const view = mount()
      const tile = await screen.findByTestId(IDS.tile)
      await waitFor(() => expect(seeAll()).not.toBeNull())
      const regions = view.container
        .querySelectorAll('[aria-live], [role="status"], [role="alert"], [role="log"]')
      expect([...regions]).toEqual([tile])
      expect(tile).toHaveAttribute('aria-live', 'polite')
    },
  )
})

describe('AC telemetry, a11y and layout', () => {
  it('reports one click per link activation, for "See all" and the tile\'s links', async () => {
    answer = WEATHER_SUMMARY_FIXTURE
    const view = mount()
    const headline = await screen.findByTestId(IDS.headline)
    await waitFor(() => expect(seeAll()).not.toBeNull())
    fireEvent.click(screen.getByTestId(IDS.count))
    expect(view.trackClick).not.toHaveBeenCalled()
    fireEvent.click(headline)
    expect(view.trackClick).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('link', { name: 'See all Weather' }))
    expect(view.trackClick).toHaveBeenCalledTimes(2)
    for (const call of view.trackClick.mock.calls) expect(call[0]).toBe('weather')
  })

  it('counts no click for a link outside the module\'s own content', () => {
    answer = new Promise(() => {})
    const trackClick = vi.fn()
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <a href="#outer">
            <WeatherModule moduleId="weather" region="rail" trackClick={trackClick} />
          </a>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const wrapper = screen.getByTestId('module-loading').nextElementSibling?.firstElementChild
    if (!wrapper) throw new Error('no click wrapper')
    fireEvent.click(wrapper)
    expect(trackClick).not.toHaveBeenCalled()
  })

  it.each<[string, WeatherSummaryDto]>([['forecast', CALM], ['warning', WEATHER_SUMMARY_FIXTURE]])(
    'axe is clean, with no inline style over the tile (%s)',
    async (_name, body) => {
      answer = body
      const view = mount()
      await screen.findByTestId(IDS.tile)
      await waitFor(() => expect(seeAll()).not.toBeNull())
      // The mount sets no styles of its own, so the scope's variables reach the tile untouched.
      expect(screen.getByTestId(IDS.tile)).not.toHaveAttribute('style')
      expect(await seriousAxeViolations(view.container)).toEqual([])
    },
  )

  it('mounts in stored order among other modules', () => {
    const view = renderPortalSubset(['socialStream', 'weather', 'trending'], {
      registrations: [weatherRegistration],
    })
    const order = [...view.container.querySelectorAll('[data-portal-module]')]
      .map(node => node.getAttribute('data-portal-module'))
    expect(order).toEqual(['socialStream', 'weather', 'trending'])
  })
})
