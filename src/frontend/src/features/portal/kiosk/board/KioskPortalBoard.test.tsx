/**
 * Story 19 (#783): the kiosk-lite board against its ACs, over the real module hooks and
 * weather tile, with a fake server, hub, social feed and cast.
 */
import { act, cleanup, screen, waitFor, within } from '@testing-library/react'
import { HubConnectionState } from '@microsoft/signalr'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetExerciseClock, setExerciseClock } from '@/core/clock'
import { api } from '@/core/services/api'
import { revisedFrame, retractedFrame } from '@/features/channels/data/dataTestUtils'
import { seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import type { FakeConnection } from '@/features/participant-shell/components/AlertBar/liveAlertsTestUtils'
import { WEATHER_SUMMARY_PENDING_FIXTURE } from '@/features/weather/contract'
import {
  NOW, alert, board, portal, post, release, renderBoard, resetWorld, serve, story, world,
} from './testUtils'

const fakes = vi.hoisted(() => {
  class FakeSource {
    readonly handlers = new Set<(view: unknown) => void>()
    readonly mode = 'realtime' as const
    subscribe(handler: (view: unknown) => void) {
      this.handlers.add(handler)
      return () => {
        this.handlers.delete(handler)
      }
    }
    start() {
      return Promise.resolve()
    }
    stop() {}
    emit(view: unknown) {
      for (const handler of [...this.handlers]) handler(view)
    }
  }
  return {
    connection: null as unknown,
    source: new FakeSource(),
    resolveFeed: vi.fn(),
    personas: [] as unknown[],
  }
})

vi.mock('@/core/auth', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/auth')>()),
  useSession: () => ({ accountId: 'acct-board', actingHumanId: 'acct-board', isReadOnly: true }),
}))
vi.mock('@/core/config/mockData', () => ({ USE_MOCK_DATA: false }))
vi.mock('@/core/services/api', () => ({ api: { get: vi.fn(), post: vi.fn() } }))
vi.mock('@/core/auth/tokenStore', () => ({
  getAccessToken: () => 'token',
  isPageIdentityCurrent: () => true,
}))
vi.mock('@/core/realtime/connection', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/realtime/connection')>()
  const { createFakeConnection } = await import(
    '@/features/participant-shell/components/AlertBar/liveAlertsTestUtils'
  )
  fakes.connection = createFakeConnection()
  return { ...actual, realtimeConnection: fakes.connection }
})
vi.mock('@/core/exerciseContext', () => {
  const context = () => ({
    exerciseId: 'ex-board', exerciseName: 'Board', timeZone: 'America/New_York', status: 'active',
  })
  return { useExerciseContext: context, useOptionalExerciseContext: context }
})
vi.mock('@/features/personas', async importOriginal => ({
  ...(await importOriginal<typeof import('@/features/personas')>()),
  usePersonas: () => ({ personas: fakes.personas, loading: false, error: undefined }),
}))
vi.mock('@/features/social/services/feedStreamSource', async importOriginal => ({
  ...(await importOriginal<typeof import('@/features/social/services/feedStreamSource')>()),
  defaultFeedStreamSource: fakes.source,
}))
vi.mock('@/features/social/services/feedService', async importOriginal => ({
  ...(await importOriginal<typeof import('@/features/social/services/feedService')>()),
  resolveFeed: fakes.resolveFeed,
}))

const { exploreFeedStore } = await import('@/features/social/explore/exploreFeedStore')
const { removedPosts } = await import('@/features/social/services/removedPosts')
const { pauseStore } = await import('../../modules/socialStream/pauseStore')
const { PERSONA } = await import('./testUtils')

const hub = () => fakes.connection as FakeConnection
const emit = (event: string, payload: unknown) => act(() => hub().emit(event, payload))
const stories = () => screen.queryAllByTestId('board-story').map(
  item => within(item).getByRole('heading').textContent,
)
const leadHeadline = () => within(screen.getByTestId('board-lead')).getByRole('heading').textContent

async function ready() {
  await screen.findByTestId('board-lead')
  await screen.findByTestId('board-release')
  await screen.findByTestId('board-post')
  await screen.findByTestId('board-trending')
  await waitFor(() => expect(screen.getByTestId('board-weather')).not.toHaveAttribute('hidden'))
  act(() => hub().transition(HubConnectionState.Connected))
}

beforeEach(() => {
  resetWorld()
  setExerciseClock({ scenarioNow: () => new Date(NOW) })
  hub().reset()
  fakes.personas = [PERSONA]
  fakes.resolveFeed.mockReset()
  fakes.resolveFeed.mockResolvedValue([
    post('p1', 1, 'Boil water notice lifted #Water'),
    post('p2', 2, 'Stay off Riverside Drive #Flood #Water'),
  ])
  fakes.source.handlers.clear()
  vi.mocked(api.get).mockReset()
  vi.mocked(api.post).mockReset()
  vi.mocked(api.get).mockImplementation(serve as typeof api.get)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  resetExerciseClock()
  exploreFeedStore.reset()
  removedPosts.resetForTests()
  pauseStore.resetForTests()
})

describe('one composition (AC1)', () => {
  it('shows the lead with its hero, three more, the weather tile, trending, post and release', async () => {
    world.alerts = [alert('a1', 'Evacuate zone B'), alert('a2', 'Shelter open')]
    renderBoard()
    await ready()
    expect(leadHeadline()).toBe('Story 1')
    expect(within(screen.getByTestId('board-lead')).getByRole('img', { name: 'Flooded street' }))
      .toBeInTheDocument()
    expect(stories()).toEqual(['Story 2', 'Story 3', 'Story 4'])
    expect(screen.queryByText('Story 5')).toBeNull()
    expect(screen.getByTestId('weather-widget-tile')).toHaveAttribute('data-size', 'display')
    expect(within(screen.getByTestId('board-trending')).getByText('#Water')).toBeInTheDocument()
    expect(screen.getByTestId('board-post')).toHaveTextContent('Stay off Riverside Drive')
    expect(screen.getByTestId('board-release')).toHaveTextContent('Release 1')
    await waitFor(() =>
      expect(screen.getByTestId('board-alert-count')).toHaveTextContent('2 alerts above'))
  })

  it.each([
    ['topStories', ['board-lead', 'board-story'], '/channels/news'],
    ['weather', ['board-weather'], '/weather'],
    ['pressLatest', ['board-press'], '/channels/press'],
    ['trending', ['board-trending'], null],
    ['socialStream', ['board-pulse'], null],
  ])('a %s module that is not in the portal is absent and never read', async (id, testIds, url) => {
    const all = ['topStories', 'socialStream', 'pressLatest', 'weather', 'trending']
    renderBoard(portal(all.filter(module => module !== id)))
    const other = id === 'topStories' ? 'board-release' : 'board-lead'
    await screen.findByTestId(other)
    await waitFor(() => expect(fakes.resolveFeed).toHaveBeenCalled())
    for (const testId of testIds) expect(screen.queryByTestId(testId)).toBeNull()
    if (url !== null) expect(world.urls.filter(read => read.startsWith(url))).toEqual([])
  })

  it('a channel switched off takes its blocks with it, although the portal still lists them', async () => {
    world.channels = ['portal', 'social']
    renderBoard()
    await screen.findByTestId('board-post')
    await waitFor(() => expect(screen.queryByTestId('board-lead')).toBeNull())
    expect(screen.queryByTestId('board-press')).toBeNull()
    expect(screen.queryByTestId('board-weather')).toBeNull()
    expect(screen.getByTestId('board-trending')).toBeInTheDocument()
  })

  it('drops a block whose read fails, with no error or loading chrome', async () => {
    world.news = 'error'
    world.press = 'error'
    world.weather = 'error'
    renderBoard()
    await screen.findByTestId('board-post')
    await waitFor(() => expect(world.urls).toContain('/weather/summary'))
    await act(async () => {})
    expect(screen.queryByTestId('board-lead')).toBeNull()
    expect(screen.queryByTestId('board-press')).toBeNull()
    expect(screen.getByTestId('board-weather')).toHaveAttribute('hidden')
    expect(board().textContent).not.toMatch(/error|try again|unavailable|loading/i)
  })

  it('has no alert count when the bar has no alerts, and one in the singular', async () => {
    renderBoard()
    await ready()
    expect(screen.queryByTestId('board-alert-count')).toBeNull()
    world.alerts = [alert('a1', 'Evacuate zone B')]
    emit('AlertsChanged', { alerts: world.alerts })
    await waitFor(() =>
      expect(screen.getByTestId('board-alert-count')).toHaveTextContent('1 alert above'))
  })
})

describe('the alert count is the alert bar\'s set (S-4)', () => {
  it('keeps the same count as the bar through a failed refetch', async () => {
    world.alerts = [alert('a1', 'Evacuate zone B'), alert('a2', 'Shelter open')]
    renderBoard()
    await ready()
    const count = () => screen.getByTestId('board-alert-count').textContent
    await waitFor(() => expect(count()).toBe('2 alerts above'))
    const reads = () => world.urls.filter(url => url === '/alerts').length
    const before = reads()
    world.alerts = 'error'
    // A malformed frame makes the bar read the set again, and that read fails.
    emit('AlertsChanged', { nonsense: true })
    await waitFor(() => expect(reads()).toBeGreaterThan(before))
    await act(async () => {})
    expect(count()).toBe('2 alerts above')
    expect(screen.getByTestId('pulse-alert-bar')).not.toHaveAttribute('data-alert-severity', 'none')
  })
})

describe('re-fit when the alert bar changes height', () => {
  const { innerWidth, innerHeight } = window
  afterEach(() => {
    Object.assign(window, { innerWidth, innerHeight })
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('zooms out when an alert arrives and back in when it clears', async () => {
    // jsdom lays nothing out: the bar is 120 px per alert, and the board sits under it.
    const resized = new Map<Element, () => void>()
    vi.stubGlobal('ResizeObserver', class {
      readonly callback: () => void
      constructor(callback: () => void) {
        this.callback = callback
      }

      observe(target: Element) {
        resized.set(target, this.callback)
      }
      unobserve() {}
      disconnect() {}
    })
    let shown = 0
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const testId = this.getAttribute('data-testid')
      const bar = Number.parseFloat(
        document.documentElement.style.getPropertyValue('--pulse-alert-height') || '0',
      )
      return {
        top: testId === 'kiosk-portal-board' ? 170 + bar : 0,
        height: testId === 'pulse-alert-bar' ? shown * 120 : 0,
      } as DOMRect
    })
    Object.assign(window, { innerWidth: 1920, innerHeight: 1080 })
    renderBoard()
    await ready()
    const zoom = () => Number(board().style.zoom)
    expect(zoom()).toBe(1)
    const barResized = () => {
      const host = screen.getByTestId('pulse-alert-bar')
      act(() => resized.get(host)?.())
    }

    emit('AlertsChanged', { alerts: [alert('a1', 'Evacuate zone B')] })
    await screen.findByTestId('board-alert-count')
    shown = 1
    barResized()
    await waitFor(() => expect(zoom()).toBeLessThan(1))

    emit('AlertsChanged', { alerts: [] })
    await waitFor(() => expect(screen.queryByTestId('board-alert-count')).toBeNull())
    shown = 0
    barResized()
    await waitFor(() => expect(zoom()).toBe(1))
  })
})

describe('live updates and retractions (AC2)', () => {
  it('revises a headline in place', async () => {
    renderBoard()
    await ready()
    const lead = screen.getByTestId('board-lead')
    const [first] = world.news as ReturnType<typeof story>[]
    if (!first) throw new Error('no lead')
    emit('ContentRevised', revisedFrame(first, { headline: 'River crests early' }))
    await waitFor(() => expect(leadHeadline()).toBe('River crests early'))
    expect(screen.getByTestId('board-lead')).toBe(lead)
  })

  it('drops a retracted lead and the next story leads', async () => {
    renderBoard()
    await ready()
    const news = world.news as ReturnType<typeof story>[]
    const [first] = news
    if (!first) throw new Error('no lead')
    world.news = news.slice(1)
    emit('ContentRetracted', retractedFrame(first))
    await waitFor(() => expect(leadHeadline()).toBe('Story 2'))
    expect(screen.queryByText('Story 1')).toBeNull()
    expect(stories()).toEqual(['Story 3', 'Story 4', 'Story 5'])
  })

  it('drops a retracted release', async () => {
    renderBoard()
    await ready()
    const [first] = world.press as ReturnType<typeof release>[]
    if (!first) throw new Error('no release')
    world.press = []
    emit('ContentRetracted', retractedFrame(first))
    await waitFor(() => expect(screen.queryByTestId('board-press')).toBeNull())
  })

  it('shows the weather headline verbatim, and drops it when retracted', async () => {
    const headline = 'tornado WARNING -- 10 AM, take cover NOW'
    world.weather = {
      ...WEATHER_SUMMARY_PENDING_FIXTURE,
      top: { productType: 'warning', state: 'pending', permalink: '/weather/x/y', headline },
    }
    renderBoard()
    await ready()
    expect(screen.getByTestId('weather-widget-headline').textContent).toBe(headline)
    world.weather = 'error'
    const product = { id: 'w1', channelId: 'weather' as const, permalink: '/weather/x/y' }
    emit('ContentRetracted', retractedFrame(product))
    await waitFor(() => expect(screen.queryByText(headline)).toBeNull())
    await waitFor(() => expect(screen.getByTestId('board-weather')).toHaveAttribute('hidden'))
  })

  it('is not a second alert surface: a count only, no message, no live region', async () => {
    world.alerts = [alert('a1', 'Evacuate zone B')]
    renderBoard()
    await ready()
    await screen.findByTestId('board-alert-count')
    expect(within(board()).queryByText(/Evacuate zone B/)).toBeNull()
    expect(board().querySelector('[role="alert"], [role="status"], [aria-live]')).toBeNull()
  })

  it('drops a taken-down post and its tag', async () => {
    renderBoard()
    await ready()
    act(() => removedPosts.add('p2'))
    await waitFor(() => expect(screen.queryByText(/Stay off Riverside Drive/)).toBeNull())
    expect(within(screen.getByTestId('board-trending')).queryByText('#Flood')).toBeNull()
  })

  it('never inherits a pause from the portal page: it has no Resume', async () => {
    pauseStore.setPaused('ex-board', true)
    renderBoard()
    await ready()
    expect(pauseStore.isPaused('ex-board')).toBe(false)
  })
})

describe('takedowns on a kiosk, which has no stream (CR-001, W-1)', () => {
  const fakeTimers = () =>
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  const tags = () => screen.getByTestId('board-trending')

  it('drops a post the next re-read no longer lists, and its tag', async () => {
    fakeTimers()
    renderBoard()
    await advance(1000)
    expect(screen.getByTestId('board-post')).toHaveTextContent('Stay off Riverside Drive')
    expect(tags()).toHaveTextContent('#Flood')
    fakes.resolveFeed.mockResolvedValue([post('p1', 1, 'Boil water notice lifted #Water')])
    await advance(35_000)
    expect(screen.queryByText(/Stay off Riverside Drive/)).toBeNull()
    expect(screen.getByTestId('board-post')).toHaveTextContent('Boil water notice lifted')
    expect(tags()).not.toHaveTextContent('#Flood')
  })

  it.each([
    ['fails', () => fakes.resolveFeed.mockRejectedValue(new Error('offline')), 35_000],
    ['hangs', () => fakes.resolveFeed.mockImplementation(() => new Promise(() => {})), 65_000],
  ])('drops both Pulse blocks when the re-read %s, and brings them back', async (_how, broke, wait) => {
    fakeTimers()
    renderBoard()
    await advance(1000)
    expect(screen.getByTestId('board-pulse')).toBeInTheDocument()
    expect(tags()).toBeInTheDocument()
    broke()
    await advance(wait)
    expect(screen.queryByTestId('board-pulse')).toBeNull()
    expect(screen.queryByTestId('board-trending')).toBeNull()
    expect(screen.getByTestId('board-lead')).toBeInTheDocument()
    fakes.resolveFeed.mockResolvedValue([post('p1', 1, 'Boil water notice lifted #Water')])
    await advance(75_000)
    expect(screen.getByTestId('board-post')).toHaveTextContent('Boil water notice lifted')
    expect(tags()).toHaveTextContent('#Water')
  })
})

describe('after a stream gap (W-2)', () => {
  it('drops the lead, release and weather when the read that follows fails', async () => {
    renderBoard()
    await ready()
    // Past the refetch throttle's window.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 2500)) })
    world.news = 'error'
    world.press = 'error'
    world.weather = 'error'
    act(() => hub().transition(HubConnectionState.Reconnecting))
    act(() => hub().transition(HubConnectionState.Connected))
    const slow = { timeout: 15_000 }
    await waitFor(() => expect(screen.queryByTestId('board-lead')).toBeNull(), slow)
    await waitFor(() => expect(screen.queryByTestId('board-release')).toBeNull(), slow)
    await waitFor(() => expect(screen.getByTestId('board-weather')).toHaveAttribute('hidden'), slow)
  }, 60_000)
})

describe('the weather tile as the board styles it (W-3, CR-002)', () => {
  it('has the DOM shape the board CSS selects', async () => {
    renderBoard()
    await ready()
    const headline = screen.getByTestId('weather-widget-headline')
    expect(headline.closest('p')).not.toBeNull()
    expect(screen.getByTestId('weather-widget-tile')).toContainElement(headline.closest('p'))
    expect(screen.getByTestId('weather-severity-chip')).toHaveAttribute('data-product-type', 'warning')
    expect(screen.getByTestId('weather-widget-alert-count')).toBeInTheDocument()
  })

  it('steps the headline down by length, also when it is revised in place', async () => {
    renderBoard()
    await ready()
    const weather = screen.getByTestId('board-weather')
    expect(weather).toHaveAttribute('data-headline-size', '56')
    const headline = 'W'.repeat(200)
    world.weather = {
      ...WEATHER_SUMMARY_PENDING_FIXTURE,
      top: { productType: 'warning', state: 'pending', permalink: '/weather/x/y', headline },
    }
    emit('AlertsChanged', { alerts: [] })
    await waitFor(() => expect(weather).toHaveAttribute('data-headline-size', '36'), { timeout: 6000 })
    expect(screen.getByTestId('weather-widget-headline').textContent).toBe(headline)
  }, 15_000)
})

describe('burst legibility (AC3)', () => {
  const burst = async (seconds: number) => {
    const changes = { post: [] as number[], tags: [] as number[] }
    let lastPost = screen.getByTestId('board-post').textContent
    let lastTags = screen.getByTestId('board-trending').textContent
    for (let tick = 1; tick <= seconds * 2; tick += 1) {
      await act(async () => {
        // 120 posts/min: one every half second, each with a new tag.
        const tag = `#Tag${Math.floor(tick / 3)}`
        fakes.source.emit(post(`b${tick}`, 3 + tick / 2, `burst ${tick} ${tag}`))
        await vi.advanceTimersByTimeAsync(500)
      })
      const nextPost = screen.getByTestId('board-post').textContent
      const nextTags = screen.getByTestId('board-trending').textContent
      if (nextPost !== lastPost) changes.post.push(tick * 500)
      if (nextTags !== lastTags) changes.tags.push(tick * 500)
      lastPost = nextPost
      lastTags = nextTags
    }
    return changes
  }

  it('updates the post and the trending list at most once per 4 s under 120 posts/min', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    renderBoard(portal(['socialStream', 'trending']), 'full')
    // A healthy push: otherwise the excerpt re-reads and drops what the server does not list.
    act(() => hub().transition(HubConnectionState.Connected))
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    const changes = await burst(30)
    for (const times of [changes.post, changes.tags]) {
      expect(times.length).toBeGreaterThan(2)
      const gaps = times.slice(1).map((time, i) => time - (times[i] ?? 0))
      expect(Math.min(...gaps)).toBeGreaterThanOrEqual(4000)
    }
    expect(screen.getAllByTestId('board-post')).toHaveLength(1)
    expect(within(screen.getByTestId('board-trending')).getAllByRole('listitem', { hidden: true })
      .length).toBeLessThanOrEqual(4)
  })

  it('follows new posts on the kiosk, which has no stream, by re-reading', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    renderBoard()
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(fakes.source.handlers.size).toBe(0)
    fakes.resolveFeed.mockResolvedValue([post('p9', 50, 'Bridge reopened #Roads')])
    await act(async () => { await vi.advanceTimersByTimeAsync(35_000) })
    expect(screen.getByTestId('board-post')).toHaveTextContent('Bridge reopened')
  })
})

describe('a display, not a page (AC4, AC6)', () => {
  it('has nothing focusable, no link, no button and no media element', async () => {
    renderBoard()
    await ready()
    expect(board().querySelectorAll(
      'a, button, input, select, textarea, video, audio, iframe, [tabindex], [contenteditable]',
    )).toHaveLength(0)
  })

  it('has a main landmark, ordered headings, a meaningful alt and no serious axe finding', async () => {
    renderBoard()
    await ready()
    expect(screen.getByRole('main')).toBe(board())
    expect(within(board()).getByRole('heading', { level: 1 })).toHaveTextContent('Fairhaven Today')
    expect(within(board()).getAllByRole('heading', { level: 2 }).map(h => h.textContent)).toEqual([
      'Story 1', 'More stories', 'Trending', 'Latest on Pulse', 'Press release', 'Weather',
    ])
    expect(await seriousAxeViolations(board())).toEqual([])
  })

  it('shows the verification mark with a text equivalent only for verified authors (SOC-052)', async () => {
    renderBoard()
    await ready()
    expect(screen.getByTestId('board-post')).toHaveTextContent('Verified account')
    cleanup()
    exploreFeedStore.reset()
    fakes.personas = [{ ...PERSONA, verified: false }]
    renderBoard()
    await screen.findByTestId('board-post')
    expect(screen.getByTestId('board-post')).not.toHaveTextContent('Verified account')
  })
})

describe('time and watermark (AC5)', () => {
  it('draws every instant through ScenarioDateline', async () => {
    renderBoard()
    await ready()
    const times = board().querySelectorAll('time')
    // Lead, three stories, the post and the release.
    expect(times).toHaveLength(6)
    for (const time of times) {
      expect(time.closest('[data-testid="scenario-dateline"]')).not.toBeNull()
    }
  })

  it('carries the exercise bands on the hero', async () => {
    renderBoard()
    await ready()
    const lead = screen.getByTestId('board-lead')
    expect(within(lead).getByTestId('watermark-slot')).toBeInTheDocument()
    await waitFor(() => expect(within(lead).getByTestId('exercise-bands')).toBeInTheDocument())
  })
})

describe('isolation and read-only (AC7)', () => {
  it('reads only session-scoped routes, writes nothing', async () => {
    renderBoard()
    await ready()
    expect(world.urls.join(' ')).not.toMatch(/ex-board|exercise/i)
    expect(api.post).not.toHaveBeenCalled()
  })

  it('never draws content from a pushed frame the session cannot read', async () => {
    renderBoard()
    await ready()
    const forged = story(99, { headline: 'Other exercise headline' })
    const reads = () => world.urls.filter(url => url.startsWith('/channels/news')).length
    const before = reads()
    emit('ContentPublished', forged)
    emit('ContentRevised', revisedFrame(forged, { headline: 'Other exercise headline' }))
    // The server (session-scoped) is asked again, and does not list it.
    await waitFor(() => expect(reads()).toBeGreaterThan(before), { timeout: 4000 })
    await act(async () => {})
    expect(screen.queryByText('Other exercise headline')).toBeNull()
    expect(leadHeadline()).toBe('Story 1')
  })

  it('a list carrying an off-host (forged) permalink is refused whole', async () => {
    world.news = [story(1, { permalink: 'https://other.example/news/x/y' }), story(2)]
    renderBoard()
    await screen.findByTestId('board-release')
    await act(async () => {})
    expect(screen.queryByTestId('board-lead')).toBeNull()
    expect(screen.queryByText('Story 2')).toBeNull()
  })
})
