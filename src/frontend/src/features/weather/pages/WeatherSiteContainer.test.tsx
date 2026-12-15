/**
 * Weather story 08 (#759): the data half of the home. The real `useWeatherSiteLive`, story 03's
 * real service and the real page seam, with only the transport (a spy on the shared axios client)
 * and the realtime connection faked. One describe per acceptance criterion.
 */
import { type ReactNode } from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AxiosResponse } from 'axios'
import { resetExerciseClock, setExerciseClock } from '@/core/clock'
import { api } from '@/core/services/api'
import type { OutletDto } from '@/features/channels'
import {
  FakeConnection,
  axiosError,
  deferred,
  manualFrames,
  retractedFrame,
  revisedFrame,
  summary,
} from '@/features/channels/data/dataTestUtils'
import { MOCK_OUTLETS } from '@/features/channels/mocks'
import { pinScenarioClock } from '@/features/channels/primitives/primitivesTestUtils'
import {
  WEATHER_SITE_EMPTY_ZONE_FIXTURE,
  WEATHER_SITE_FIXTURE,
  WEATHER_SITE_WARNING_PRODUCT,
  WEATHER_SITE_WATCH_PRODUCT,
  type WeatherSiteDto,
} from '@/features/weather/contract'
import { readSrcFile } from '@/test/readSource'
import '@/features/weather/index'
import { resetZoneMemory, rememberZone, rememberedZone } from '../hooks/weatherZoneMemory'
import { WeatherOutletContext } from '../layout/weatherOutletContext'
import { WeatherSiteContainer } from './WeatherSiteContainer'

vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'America/Chicago' }),
  useOptionalExerciseContext: () => undefined,
}))

const WEATHER = MOCK_OUTLETS.find(o => o.channelId === 'weather') as OutletDto
const NORTH = 'kestrel-county-north'
const WARNING_HEADLINE = WEATHER_SITE_WARNING_PRODUCT.summary.headline

type SiteAnswer = WeatherSiteDto | 'not-found' | 'error'
let answers: Record<string, SiteAnswer>
let siteCalls: { zone: string | undefined }[]
const RUNAWAY_READS = 40

function installTransport(): void {
  vi.spyOn(api, 'get').mockImplementation((async (url: string, config?: { params?: { zone?: string } }) => {
    if (url !== '/weather/site') throw new Error(`unexpected GET ${url}`)
    const zone = config?.params?.zone
    siteCalls.push({ zone })
    // A broken stamp / key makes the confirmation re-read for ever (microtask-fast): cap it with
    // a NAMED failure instead of letting the worker run out of memory.
    if (siteCalls.length > RUNAWAY_READS) throw new Error('runaway site read loop')
    const answer = answers[zone ?? NORTH]
    if (answer === undefined || answer === 'not-found') throw axiosError(404)
    if (answer === 'error') throw axiosError(500)
    return { data: structuredClone(answer), status: 200 } as AxiosResponse
  }) as unknown as typeof api.get)
}

beforeEach(() => {
  answers = { [NORTH]: WEATHER_SITE_FIXTURE, 'harbor-point': WEATHER_SITE_EMPTY_ZONE_FIXTURE }
  siteCalls = []
  pinScenarioClock('2026-12-02T14:40:00Z')
  resetZoneMemory()
  installTransport()
})
afterEach(() => {
  vi.restoreAllMocks()
  resetExerciseClock()
})

function LocationProbe() {
  const { pathname, state } = useLocation()
  return (
    <>
      <output data-testid="location">{pathname}</output>
      <output data-testid="location-state">{JSON.stringify(state)}</output>
    </>
  )
}

function Back() {
  const navigate = useNavigate()
  return <button type="button" onClick={() => void navigate(-1)}>back</button>
}

interface Rig {
  readonly connection: FakeConnection
  readonly tick: () => void
  readonly client: QueryClient
}

function ZoneRoute({ rig }: { readonly rig: Rig }) {
  const { zoneSlug } = useParams()
  return (
    <WeatherSiteContainer
      key={zoneSlug ?? 'default'}
      zoneSlug={zoneSlug}
      stream={{ connection: rig.connection, scheduleFrame: rigFrames.scheduleFrame }}
    />
  )
}
let rigFrames = manualFrames()

function mount(
  path: string | { pathname: string; state: unknown } = '/weather',
  client?: QueryClient,
  extra?: ReactNode,
) {
  rigFrames = manualFrames()
  const rig: Rig = {
    connection: new FakeConnection(),
    tick: () => rigFrames.tick(),
    client: client ?? new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  }
  const view = render(
    <QueryClientProvider client={rig.client}>
      <WeatherOutletContext.Provider value={WEATHER}>
        <MemoryRouter initialEntries={[path]}>
          {extra}
          <LocationProbe />
          <Routes>
            <Route path="/weather" element={<ZoneRoute rig={rig} />} />
            <Route path="/weather/zones/:zoneSlug" element={<ZoneRoute rig={rig} />} />
          </Routes>
        </MemoryRouter>
      </WeatherOutletContext.Provider>
    </QueryClientProvider>,
  )
  return { ...view, rig }
}

const homeZone = () => screen.getByTestId('weather-home').getAttribute('data-zone')

describe('AC Zone selector and not-found (WX-004, XC-001)', () => {
  it('is pending, then renders the default zone; the request carries no exercise id', async () => {
    mount('/weather')
    expect(screen.queryByTestId('weather-home')).toBeNull()
    await screen.findByTestId('weather-home')
    expect(homeZone()).toBe(NORTH)
    expect(siteCalls).toEqual([{ zone: undefined }])
    expect(JSON.stringify(vi.mocked(api.get).mock.calls)).not.toContain('ex-1')
    expect(document.title).toContain('Northern Kestrel County')
  })

  it('an unknown zone slug renders the participant not-found, with no masthead', async () => {
    answers.nowhere = 'not-found'
    mount('/weather/zones/nowhere')
    expect(await screen.findByTestId('channel-not-found')).toBeInTheDocument()
    expect(screen.queryByTestId('weather-masthead')).toBeNull()
    expect(screen.queryByTestId('weather-home')).toBeNull()
  })

  it('deep link: /weather/zones/:zoneSlug reads that zone', async () => {
    mount('/weather/zones/harbor-point')
    await screen.findByTestId('weather-home')
    expect(homeZone()).toBe('harbor-point')
    expect(siteCalls[0]).toEqual({ zone: 'harbor-point' })
  })

  it('choosing a zone navigates to its deep link, remembers it and moves focus to the heading', async () => {
    mount('/weather')
    await screen.findByTestId('weather-home')
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Zone' }), 'harbor-point')
    // Choosing alone does not navigate (WCAG 3.2.2); "Show" does.
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/weather$/)
    await userEvent.click(screen.getByRole('button', { name: 'Show' }))
    await waitFor(() => expect(homeZone()).toBe('harbor-point'))
    expect(screen.getByTestId('location')).toHaveTextContent('/weather/zones/harbor-point')
    expect(rememberedZone('ex-1')).toBe('harbor-point')
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus())
  })

  it('persists for the session: /weather opens the remembered zone, client-side only', async () => {
    rememberZone('ex-1', 'harbor-point')
    mount('/weather')
    await screen.findByTestId('weather-home')
    expect(homeZone()).toBe('harbor-point')
    expect(screen.getByRole('combobox', { name: 'Zone' })).toHaveValue('harbor-point')
  })

  it('a remembered zone the server no longer knows falls back to the default, never a not-found', async () => {
    rememberZone('ex-1', 'gone')
    answers.gone = 'not-found'
    mount('/weather')
    await screen.findByTestId('weather-home')
    expect(homeZone()).toBe(NORTH)
    expect(rememberedZone('ex-1')).toBe(NORTH)
    expect(siteCalls.map(c => c.zone)).toEqual(['gone', undefined])
  })

  it('a failed read shows the channel retry, and retrying recovers', async () => {
    answers[NORTH] = 'error'
    mount('/weather')
    await screen.findByTestId('weather-error')
    answers[NORTH] = WEATHER_SITE_FIXTURE
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await screen.findByTestId('weather-home')
  })
})

describe('L3: the focus-heading flag is one-shot', () => {
  it('focuses the heading once, drops the flag from the history entry, and back never re-focuses', async () => {
    mount({ pathname: `/weather/zones/${NORTH}`, state: { focusHeading: true } }, undefined, <Back />)
    await screen.findByTestId('weather-home')
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus())
    await waitFor(() => expect(screen.getByTestId('location-state')).toHaveTextContent('null'))
    // Navigate to another zone and come back to the consumed entry.
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Zone' }), 'harbor-point')
    await userEvent.click(screen.getByRole('button', { name: 'Show' }))
    await waitFor(() => expect(homeZone()).toBe('harbor-point'))
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus())
    await waitFor(() => expect(screen.getByTestId('location-state')).toHaveTextContent('null'))
    ;(document.activeElement as HTMLElement | null)?.blur()
    await userEvent.click(screen.getByRole('button', { name: 'back' }))
    await waitFor(() => expect(homeZone()).toBe(NORTH))
    expect(screen.getByRole('heading', { level: 1 })).not.toHaveFocus()
  })
})

describe('AC Live and scenario-clocked', () => {
  function productFrame(headline = 'New product') {
    return summary({
      channelId: 'weather',
      kind: 'weather_product',
      headline,
      outlet: { id: WEATHER.id, channelId: 'weather', slug: WEATHER.slug, name: WEATHER.name, skinKey: 'weather-desk' },
    })
  }

  it('a ContentPublished frame for the weather channel refetches without losing zone or page', async () => {
    answers['harbor-point'] = WEATHER_SITE_EMPTY_ZONE_FIXTURE
    const { rig } = mount('/weather/zones/harbor-point')
    await screen.findByTestId('weather-home')
    const heading = screen.getByRole('heading', { level: 1 })
    expect(screen.getByTestId('weather-no-alerts')).toBeInTheDocument()
    const calls = siteCalls.length
    answers['harbor-point'] = {
      ...WEATHER_SITE_EMPTY_ZONE_FIXTURE,
      products: [{ ...WEATHER_SITE_WATCH_PRODUCT }],
    }
    act(() => {
      rig.connection.emit('ContentPublished', productFrame())
      rig.tick()
    })
    await waitFor(() => expect(screen.getByTestId('weather-alert-list')).toBeInTheDocument())
    expect(siteCalls.length).toBeGreaterThan(calls)
    expect(siteCalls.at(-1)).toEqual({ zone: 'harbor-point' })
    // Patched in place: the same heading node, the same zone.
    expect(screen.getByRole('heading', { level: 1 })).toBe(heading)
    expect(homeZone()).toBe('harbor-point')
  })

  it('ContentRevised and ContentRetracted frames refetch too; another channel\'s frames do not', async () => {
    const { rig } = mount('/weather')
    await screen.findByTestId('weather-home')
    const base = siteCalls.length
    const news = summary({ channelId: 'news' })
    act(() => {
      rig.connection.emit('ContentPublished', news)
      rig.connection.emit('ContentRevised', revisedFrame(news))
      rig.connection.emit('ContentRetracted', retractedFrame(news))
      rig.tick()
    })
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(siteCalls.length).toBe(base)

    const product = productFrame()
    answers[NORTH] = { ...WEATHER_SITE_FIXTURE, products: [WEATHER_SITE_WATCH_PRODUCT] }
    act(() => {
      rig.connection.emit('ContentRetracted', retractedFrame({
        id: WEATHER_SITE_WARNING_PRODUCT.summary.id,
        channelId: 'weather',
        permalink: WEATHER_SITE_WARNING_PRODUCT.summary.permalink,
      }))
      rig.tick()
    })
    await waitFor(() => expect(screen.queryByText(WARNING_HEADLINE)).toBeNull())
    expect(product.channelId).toBe('weather')
  })

  it('a ScenarioClockChanged (the shared clock notifying) refetches the site', async () => {
    const listeners = new Set<() => void>()
    const epoch = Date.parse('2026-12-02T14:40:00Z')
    setExerciseClock({
      scenarioNow: () => new Date(epoch),
      subscribe: fn => {
        listeners.add(fn)
        return () => {
          listeners.delete(fn)
        }
      },
    })
    mount('/weather')
    await screen.findByTestId('weather-home')
    const base = siteCalls.length
    await waitFor(() => expect(listeners.size).toBeGreaterThan(0))
    // A time jump: the server now answers as of the new scenario time.
    answers[NORTH] = { ...WEATHER_SITE_FIXTURE, products: [] }
    await new Promise(resolve => setTimeout(resolve, 2100)) // clear the burst window
    act(() => {
      for (const notify of [...listeners]) notify()
    })
    await waitFor(() => expect(siteCalls.length).toBeGreaterThan(base))
    await waitFor(() => expect(screen.getByTestId('weather-no-alerts')).toBeInTheDocument())
  })
})

describe('M1: the real-clock gate follows the clock, not the first render', () => {
  const WATCH = WEATHER_SITE_WATCH_PRODUCT.summary.headline
  const stateOf = (headline: string) => screen.getByRole('link', { name: headline })
    .closest('[data-testid="weather-alert"]')?.getAttribute('data-alert-state')

  it('a wall-mirroring clock keeps server states; once a running clock is applied and the refetch lands, states are recomputed', async () => {
    // Wall time is long before the scenario: a recompute from it would make everything PENDING.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.parse('2020-01-01T00:00:00Z'))
    resetExerciseClock()
    const { rig } = mount('/weather')
    await screen.findByTestId('weather-home')
    expect(stateOf(WATCH)).toBe('active') // the server's state stands
    // The server clock syncs (scenario is past the watch's 20:00Z expiry) and a frame refetches.
    pinScenarioClock('2026-12-02T20:30:00Z')
    act(() => {
      rig.connection.emit('ContentRevised', revisedFrame({
        id: WEATHER_SITE_WATCH_PRODUCT.summary.id,
        channelId: 'weather',
        permalink: WEATHER_SITE_WATCH_PRODUCT.summary.permalink,
      }))
      rig.tick()
    })
    await waitFor(() => expect(stateOf(WATCH)).toBe('expired'))
    vi.useRealTimers()
  })
})

describe('AC Fail closed: a retracted product never shows from a cached site response (Critical)', () => {
  /** Records whether `text` was EVER in the document, in any mutation. */
  function watchText(text: string) {
    let seen = document.body.textContent?.includes(text) === true
    const observer = new MutationObserver(() => {
      if (document.body.textContent?.includes(text) === true) seen = true
    })
    observer.observe(document.body, { childList: true, subtree: true, characterData: true })
    return { ever: () => seen, stop: () => observer.disconnect() }
  }

  // `/weather` opens the remembered zone, so the zone is pinned by the URL here: the second visit
  // MUST hit the cache the first one wrote. (With no zone in the URL the key can differ.)
  it.each([
    ['the default zone, by its deep link', `/weather/zones/${NORTH}`],
    ['/weather with no zone remembered', '/weather'],
  ])('returning after a retraction the page never heard shows loading, never the cached warning (%s)', async (_name, path) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const first = mount(path, client)
    await screen.findByText(WARNING_HEADLINE)
    first.unmount()
    resetZoneMemory()
    // The warning is retracted while the reader is elsewhere: no mounted hook hears the frame.
    // The cache still holds it.
    const cached = client.getQueryCache().getAll().map(q => q.state.data)
    expect(JSON.stringify(cached)).toContain(WARNING_HEADLINE)
    const retractedSite = { ...WEATHER_SITE_FIXTURE, products: [WEATHER_SITE_WATCH_PRODUCT] }
    const pending = deferred<AxiosResponse>()
    let confirmingReads = 0
    vi.mocked(api.get).mockImplementation((() => {
      confirmingReads += 1
      if (confirmingReads > RUNAWAY_READS) return Promise.reject(new Error('runaway site read loop'))
      return pending.promise
    }) as unknown as typeof api.get)

    const watch = watchText(WARNING_HEADLINE)
    mount(path, client)
    // The confirming read is in flight: the cached rows are NOT shown.
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(screen.queryByTestId('weather-home')).toBeNull()
    expect(screen.queryByText(WARNING_HEADLINE)).toBeNull()

    await act(async () => {
      pending.resolve({ data: structuredClone(retractedSite), status: 200 } as AxiosResponse)
      await pending.promise
    })
    await screen.findByTestId('weather-home')
    expect(screen.queryByText(WARNING_HEADLINE)).toBeNull()
    expect(screen.getByText(WEATHER_SITE_WATCH_PRODUCT.summary.headline)).toBeInTheDocument()
    expect(watch.ever()).toBe(false)
    watch.stop()
    // Bounded: a broken stamp / key must fail HERE by name, not loop until the worker dies.
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(confirmingReads).toBeLessThanOrEqual(2)
  })

  it('when the confirming read FAILS, the reader sees the error state, never the cached warning', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const first = mount('/weather', client)
    await screen.findByText(WARNING_HEADLINE)
    first.unmount()
    answers[NORTH] = 'error'
    const watch = watchText(WARNING_HEADLINE)
    mount('/weather', client)
    await screen.findByTestId('weather-error')
    expect(screen.queryByText(WARNING_HEADLINE)).toBeNull()
    expect(watch.ever()).toBe(false)
    watch.stop()
    const callsAtError = siteCalls.length
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(siteCalls.length).toBe(callsAtError) // a failed read is not retried in a loop
    expect(siteCalls.length).toBeLessThanOrEqual(4)
  })

  it('once confirmed, a background refetch never drops the page back to loading', async () => {
    const { rig } = mount('/weather')
    await screen.findByText(WARNING_HEADLINE)
    const held = deferred<AxiosResponse>()
    vi.mocked(api.get).mockImplementation((() => held.promise) as unknown as typeof api.get)
    act(() => {
      rig.connection.emit('ContentRevised', revisedFrame({
        id: WEATHER_SITE_WARNING_PRODUCT.summary.id,
        channelId: 'weather',
        permalink: WEATHER_SITE_WARNING_PRODUCT.summary.permalink,
      }))
      rig.tick()
    })
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(screen.getByTestId('weather-home')).toBeInTheDocument()
    expect(screen.getByText(WARNING_HEADLINE)).toBeInTheDocument()
    held.resolve({ data: structuredClone(WEATHER_SITE_FIXTURE), status: 200 } as AxiosResponse)
  })
})

describe('M-004: the fail-closed wiring is pinned by name', () => {
  // A queryFn that does not stamp (or stamps another key, or a non-full read) makes the shared
  // confirmation re-read for ever and the worker run out of memory before any runtime assertion
  // can fail. So the three wiring facts are asserted from source, where the failure has a name.
  const hook = readSrcFile('features/weather/hooks/useWeatherSiteLive.ts')
    .replace(/\/\*[\s\S]*?\*\//g, '')

  it('stamps every read of the confirmed query key as a FULL read', () => {
    expect(hook).toMatch(/stampRead\(queryClient, queryKey, signal, true\)/)
  })
  it('confirms the same key it stamps and never exposes the cache unconfirmed', () => {
    expect(hook).toMatch(/useReadConfirmation\(\{ queryClient, queryKey,/)
    expect(hook).toMatch(/confirmation\.confirmed && site !== undefined/)
  })
})
