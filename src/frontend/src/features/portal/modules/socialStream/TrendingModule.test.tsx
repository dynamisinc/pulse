/**
 * Story 10 (#774) "Trending": top five text chips linking into Pulse, hidden with no
 * topics or with Social disabled (conflict C-3), and calm under burst.
 */
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import { renderPortalSubset } from '@/features/portal/layout/testing'
import { portalModuleRegistry } from '@/features/portal/layout'
import { post, Providers, type Click } from './testUtils'

const fakes = vi.hoisted(() => {
  const hub = {
    state: 'Connected' as string,
    listeners: new Set<(state: string) => void>(),
    emit(state: string) {
      hub.state = state
      for (const listener of [...hub.listeners]) listener(state)
    },
  }
  return {
    hub,
    trending: vi.fn(),
    /** Social's own hook, for the tests that need the ranking to follow the baseline. */
    realTrending: undefined as unknown as typeof import('@/features/social').useTrending,
    resolveFeed: vi.fn(),
  }
})

vi.mock('@/core/realtime/connection', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/realtime/connection')>()),
  realtimeConnection: {
    get state() {
      return fakes.hub.state
    },
    onStateChange(listener: (state: string) => void) {
      fakes.hub.listeners.add(listener)
      return () => {
        fakes.hub.listeners.delete(listener)
      }
    },
    subscribe: () => () => {},
    start: () => Promise.resolve(),
    stop: () => Promise.resolve(),
  },
}))

vi.mock('@/features/social', async importOriginal => {
  const actual = await importOriginal<typeof import('@/features/social')>()
  fakes.realTrending = actual.useTrending
  return { ...actual, useTrending: fakes.trending }
})

vi.mock('@/features/social/services/feedService', async importOriginal => ({
  ...(await importOriginal<typeof import('@/features/social/services/feedService')>()),
  resolveFeed: fakes.resolveFeed,
}))

const { exploreFeedStore } = await import('@/features/social/explore/exploreFeedStore')
const { removedPosts } = await import('@/features/social/services/removedPosts')
const { TrendingModule } = await import('./TrendingModule')
const { pauseStore } = await import('./pauseStore')
const { socialStreamRegistration, trendingRegistration } = await import('./register')

const topic = (tag: string) => ({
  tag: tag.toLowerCase(), display: `#${tag}`, category: 'Trending', postCount: 3,
})
let answer: unknown
const give = (tags: string[], loading = false, failed = false) => {
  answer = { topics: tags.map(topic), loading, failed }
}

beforeEach(() => {
  vi.useFakeTimers()
  fakes.hub.state = 'Connected'
  fakes.hub.listeners.clear()
  fakes.trending.mockImplementation(() => answer)
  fakes.resolveFeed.mockReset()
  // One post per topic tag.
  fakes.resolveFeed.mockResolvedValue(
    ['a', 'b', 'c', 'd', 'e'].map((tag, i) => post(`p-${tag}`, i, { text: `post #${tag}` })),
  )
})
afterEach(() => {
  pauseStore.resetForTests()
  exploreFeedStore.reset()
  removedPosts.resetForTests()
  vi.useRealTimers()
})

const clicks: Click[] = []
function ui() {
  return (
    <Providers clicks={clicks}>
      <TrendingModule moduleId="trending" region="rail" trackClick={() => {}} />
    </Providers>
  )
}
/** Renders and lets the exercise context resolve. */
async function mount() {
  const view = render(ui())
  await act(() => vi.advanceTimersByTimeAsync(500))
  return view
}
const chips = () => within(screen.getByRole('list')).queryAllByRole('link').map(a => a.textContent)

describe('Trending', () => {
  it('lists five text chips that open the topic in Pulse', async () => {
    clicks.length = 0
    give(['Water', 'Zone2', 'BoilNotice', 'Fairhaven', 'Millbrook'])
    await mount()
    expect(fakes.trending).toHaveBeenCalledWith(5)
    expect(chips()).toEqual(['#Water', '#Zone2', '#BoilNotice', '#Fairhaven', '#Millbrook'])
    const first = screen.getByRole('link', { name: '#Water' })
    expect(first).toHaveAttribute('href', '/hashtag/water')
    fireEvent.click(first)
    expect(screen.getByTestId('where').textContent).toBe('/hashtag/water')
    expect(clicks).toEqual([{ moduleId: 'trending', contentId: undefined }])
  })

  it.each([
    ['no topics', () => give([])],
    ['a failed read', () => give([], false, true)],
  ])('renders nothing with %s', async (_name, set) => {
    set()
    await mount()
    expect(screen.queryByRole('heading')).toBeNull()
  })

  it('re-orders at most once per 4 s, and not under focus', async () => {
    give(['A', 'B'])
    const view = await mount()
    give(['B', 'A'])
    view.rerender(ui())
    expect(chips()).toEqual(['#A', '#B'])
    act(() => { vi.advanceTimersByTime(4_000) })
    expect(chips()).toEqual(['#B', '#A'])

    act(() => screen.getByRole('link', { name: '#B' }).focus())
    give(['A', 'B'])
    view.rerender(ui())
    act(() => { vi.advanceTimersByTime(20_000) })
    expect(chips()).toEqual(['#B', '#A'])
  })

  it('mounted alone, pauses and resumes from the keyboard (WCAG 2.2.2)', async () => {
    give(['A', 'B'])
    const view = await mount()
    // Let the first window finish on the fake timers before userEvent needs real ones.
    act(() => { vi.advanceTimersByTime(5_000) })
    vi.useRealTimers()
    const user = userEvent.setup()
    await user.tab()
    // "See all", then the button.
    await user.tab()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Pause updates' }))
    await user.keyboard('{Enter}')
    expect(screen.getByRole('button', { name: 'Resume' })).toBeInTheDocument()

    vi.useFakeTimers()
    give(['B', 'A'])
    view.rerender(ui())
    act(() => { vi.advanceTimersByTime(20_000) })
    expect(chips()).toEqual(['#A', '#B'])

    vi.useRealTimers()
    screen.getByRole('button', { name: 'Resume' }).focus()
    await user.keyboard(' ')
    expect(chips()).toEqual(['#B', '#A'])
    expect(screen.getByRole('button', { name: 'Pause updates' })).toBeInTheDocument()
  })

  it('blanks a taken-down tag at once, even paused, keeping its row', async () => {
    give(['A', 'B', 'C'])
    await mount()
    fireEvent.click(screen.getByRole('button', { name: 'Pause updates' }))
    const focused = screen.getByRole('link', { name: '#B' })
    act(() => focused.focus())
    act(() => removedPosts.add('p-b'))
    expect(chips()).toEqual(['#A', '#C'])
    expect(screen.getByRole('list').querySelectorAll('li')).toHaveLength(3)
    expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Trending topics' }))
  })

  it('changes no chip when a shown tag merely falls out of the ranking', async () => {
    give(['A', 'B', 'C', 'D', 'E'])
    const view = await mount()
    fireEvent.click(screen.getByRole('button', { name: 'Pause updates' }))
    // Five other tags overtake them all; nothing was removed.
    give(['F', 'G', 'H', 'I', 'J'])
    view.rerender(ui())
    act(() => { vi.advanceTimersByTime(20_000) })
    expect(chips()).toEqual(['#A', '#B', '#C', '#D', '#E'])
  })

  it('stays mounted when every shown tag is taken down', async () => {
    give(['A'])
    const view = await mount()
    give(['A', 'F'])
    view.rerender(ui())
    act(() => removedPosts.add('p-a'))
    expect(chips()).toEqual(['#F'])
  })

  it('is axe clean while paused', async () => {
    give(['Water'])
    const { container } = await mount()
    fireEvent.click(screen.getByRole('button', { name: 'Pause updates' }))
    vi.useRealTimers()
    expect(await seriousAxeViolations(container)).toEqual([])
  })

  it('is axe clean', async () => {
    give(['Water', 'Zone2'])
    const { container } = await mount()
    vi.useRealTimers()
    expect(await seriousAxeViolations(container)).toEqual([])
  })
})

describe('Trending: removals no push reported', () => {
  const tagged = (...tags: string[]) =>
    tags.map((tag, i) => post(`p-${tag}`, i, { text: `post #${tag}` }))
  const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

  /** A passive mount over Social's real ranking. */
  async function mountReadOnly() {
    fakes.trending.mockImplementation(fakes.realTrending)
    render(
      <Providers variant="readOnly">
        <TrendingModule moduleId="trending" region="rail" trackClick={() => {}} />
      </Providers>,
    )
    await tick(500)
  }

  it('a passive mount drops a taken-down tag on its re-read, and it stays gone', async () => {
    fakes.resolveFeed.mockResolvedValue(tagged('a', 'b', 'c'))
    await mountReadOnly()
    fakes.resolveFeed.mockResolvedValue(tagged('a', 'c'))
    await tick(30_000)
    expect(chips()).not.toContain('#b')
    await tick(10_000)
    expect([...chips()].sort()).toEqual(['#a', '#c'])
  })

  it('a passive mount picks up new tags and stays populated', async () => {
    fakes.resolveFeed.mockResolvedValue(tagged('a'))
    await mountReadOnly()
    fakes.resolveFeed.mockResolvedValue(tagged('x', 'y'))
    await tick(30_000)
    await tick(5_000)
    expect([...chips()].sort()).toEqual(['#x', '#y'])
  })

  it('after a reconnect, drops a missed takedown though the ranking still lists it', async () => {
    give(['A', 'B', 'C'])
    await mount()
    fakes.resolveFeed.mockResolvedValue(tagged('a', 'c'))
    act(() => fakes.hub.emit('Reconnecting'))
    act(() => fakes.hub.emit('Connected'))
    await tick(100)
    expect(chips()).toEqual(['#A', '#C'])
    await tick(10_000)
    expect(chips()).toEqual(['#A', '#C'])
  })
})

describe('registration (PC-1 / PC-5)', () => {
  it('registers both modules on the social channel, in the rail', () => {
    expect(portalModuleRegistry.get('socialStream')).toBe(socialStreamRegistration)
    expect(portalModuleRegistry.get('trending')).toBe(trendingRegistration)
    for (const registration of [socialStreamRegistration, trendingRegistration]) {
      expect(registration).toMatchObject({ channelId: 'social', region: 'rail' })
    }
  })

  it('both are dropped when Social is disabled (conflict C-3)', () => {
    renderPortalSubset(['socialStream', 'trending', 'weather'], {
      registrations: [socialStreamRegistration, trendingRegistration],
      enabledChannels: ['weather'],
    })
    expect(screen.queryByRole('heading', { name: /pulse|trending/i })).toBeNull()
    expect(screen.getByRole('heading', { name: 'Weather' })).toBeInTheDocument()
  })
})
