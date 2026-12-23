/**
 * Story 10 (#774): the Social Stream module over the REAL shared Explore baseline, its
 * feed read and arrival source stubbed at Social's module seam. One block per AC:
 * excerpt, deep links, burst-safe (bench), pause, scenario time, isolation, a11y.
 */
import { Profiler, useState } from 'react'
import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import { arrival, post, Providers, type Click } from './testUtils'

const fakes = vi.hoisted(() => {
  class FakeSource {
    readonly handlers = new Set<(view: unknown) => void>()
    starts = 0
    readonly mode = 'realtime' as const
    subscribe(handler: (view: unknown) => void) {
      this.handlers.add(handler)
      return () => {
        this.handlers.delete(handler)
      }
    }
    start() {
      this.starts += 1
      return Promise.resolve()
    }
    stop() {}
    emit(view: unknown) {
      for (const handler of [...this.handlers]) handler(view)
    }
  }
  const hub = {
    state: 'Connected' as string,
    listeners: new Set<(state: string) => void>(),
    emit(state: string) {
      hub.state = state
      for (const listener of [...hub.listeners]) listener(state)
    },
  }
  return { source: new FakeSource(), resolveFeed: vi.fn(), hub }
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
const { SocialStreamModule, SocialStreamFeed, SocialStreamView } =
  await import('./SocialStreamModule')
const { useSocialExcerpt, useSocialExcerptStore } = await import('./useSocialExcerpt')
const { TrendingModule } = await import('./TrendingModule')
const { pauseStore } = await import('./pauseStore')
const { runSessionResets } = await import('@/core/auth/sessionReset')

const BASELINE = [
  post('p1', 1),
  post('p2', 2),
  post('reply', 3, { inReplyTo: { postId: 'p1', authorHandle: 'FairhavenWater' } }),
  post('p3', 4),
  post('p4', 5),
  post('p5', 6),
  post('p6', 7),
]

beforeEach(() => {
  vi.useFakeTimers()
  fakes.resolveFeed.mockReset()
  fakes.resolveFeed.mockResolvedValue(BASELINE)
  fakes.source.handlers.clear()
  fakes.hub.state = 'Connected'
  fakes.hub.listeners.clear()
})

afterEach(() => {
  exploreFeedStore.reset()
  removedPosts.resetForTests()
  pauseStore.resetForTests()
  vi.useRealTimers()
})

/** The fake timers' own time: test pacing only, never shown (COR-053). */
const fakeNow = () => vi.getMockedSystemTime()?.getTime() ?? 0

const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

const clicksOf: Click[] = []
async function mount() {
  clicksOf.length = 0
  const view = render(
    <Providers clicks={clicksOf}>
      <SocialStreamModule
        moduleId="socialStream"
        region="rail"
        trackClick={target => {
          clicksOf.push({ moduleId: 'socialStream', contentId: target?.contentId })
        }}
      />
    </Providers>,
  )
  await tick(500)
  return view
}

const shownIds = () =>
  screen.queryAllByTestId('post-card').map(card => card.getAttribute('data-post-id'))
const list = () => screen.getByTestId('social-excerpt')

/** Emits posts and lets Social's 250 ms batch publish them. */
async function emit(...ids: [string, number][]) {
  act(() => {
    for (const [id, second] of ids) fakes.source.emit(arrival(id, second))
  })
  await tick(300)
}

describe('excerpt', () => {
  it('shows the five newest top-level posts with no engagement affordance', async () => {
    await mount()
    expect(shownIds()).toEqual(['p6', 'p5', 'p4', 'p3', 'p2'])
    expect(screen.queryByTestId('post-actions')).toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByRole('button', { name: /reply|repost|like|follow|pin/i })).toBeNull()
    expect(screen.getByTestId('social-brand-scope')).toContainElement(list())
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Latest from Pulse')
  })

  it('keeps five slots with fewer posts, and hides with none', async () => {
    fakes.resolveFeed.mockResolvedValue([post('only', 1)])
    await mount()
    expect(list().querySelectorAll('li')).toHaveLength(5)
    expect(within(list()).getAllByRole('listitem')).toHaveLength(1)
  })

  it('renders nothing with no posts, and appears when the first one arrives', async () => {
    fakes.resolveFeed.mockResolvedValue([])
    await mount()
    expect(screen.queryByRole('heading')).toBeNull()
    await emit(['first', 30])
    expect(shownIds()).toEqual(['first'])
  })

  it('replaces media and link cards with a one-line note', async () => {
    fakes.resolveFeed.mockResolvedValue([
      post('img', 2, { media: [{ kind: 'image', alt: 'a photo' }] as never }),
      post('link', 1, {
        text: 'Read this\n/news/x/story',
        linkPreview: {
          title: 'Plant update', domain: 'newsline7.example', imageLabel: 'img',
          permalink: '/news/x/story',
        },
      }),
    ])
    await mount()
    expect(screen.queryByTestId('post-media')).toBeNull()
    expect(screen.queryByTestId('post-link-preview')).toBeNull()
    expect(screen.getByText('Photo')).toBeInTheDocument()
    expect(screen.getByText('Plant update')).toBeInTheDocument()
    expect(screen.queryByText(/\/news\/x\/story/)).toBeNull()
  })
})

describe('useSocialExcerpt (the kiosk board, story 19)', () => {
  it('returns the coalesced five with their authors, and can pause', async () => {
    const { result } = renderHook(() => useSocialExcerpt(), { wrapper: Providers })
    await tick(500)
    expect(result.current.status).toBe('ready')
    expect(result.current.slots.map(slot => slot?.id)).toEqual(['p6', 'p5', 'p4', 'p3', 'p2'])
    expect(result.current.slots[0]?.author.handle).toBe('FairhavenWater')
    act(() => result.current.setPaused(true))
    await emit(['new', 30])
    await tick(10_000)
    expect(result.current.paused).toBe(true)
    expect(result.current.slots[0]?.id).toBe('p6')
  })
})

describe('deep links (PRT-005)', () => {
  it('opens the thread and reports the post', async () => {
    await mount()
    const open = screen.getAllByTestId('post-open-target')[0]
    if (!open) throw new Error('no card')
    fireEvent.click(open)
    expect(screen.getByTestId('where').textContent).toBe('/FairhavenWater/status/p6')
    expect(clicksOf).toEqual([{ moduleId: 'socialStream', contentId: 'p6' }])
  })

  it('opens the author profile and reports the activation', async () => {
    await mount()
    const author = screen.getAllByTestId('post-author-target')[0]
    if (!author) throw new Error('no author')
    fireEvent.click(author)
    expect(screen.getByTestId('where').textContent).toBe('/FairhavenWater')
    expect(clicksOf).toEqual([
      { moduleId: 'socialStream', contentId: 'persona-fairhavenwater' },
    ])
  })
})

describe('burst-safe (NFR-002) bench: 120 posts/min', () => {
  /** The module's two halves, with a commit recorder on the visible one only. */
  function Bench({ onCommit }: { readonly onCommit: () => void }) {
    const store = useSocialExcerptStore()
    const [trackClick] = useState(() => () => {})
    return (
      <>
        <SocialStreamFeed store={store} />
        <Profiler id="view" onRender={onCommit}>
          <SocialStreamView
            moduleId="socialStream"
            region="rail"
            trackClick={trackClick}
            store={store}
          />
        </Profiler>
      </>
    )
  }

  it('updates once per 4 s at most, with five slots throughout', async () => {
    const commits: number[] = []
    render(<Providers><Bench onCommit={() => commits.push(fakeNow())} /></Providers>)
    await tick(500)
    await tick(4_000)
    commits.length = 0

    const updates: number[] = []
    const slotCounts = new Set<number>()
    const observer = new MutationObserver(() => {
      updates.push(fakeNow())
      slotCounts.add(list().querySelectorAll('li').length)
    })
    observer.observe(list().querySelector('ul') as HTMLElement, { childList: true })

    for (let second = 1; second <= 60; second += 1) {
      act(() => {
        fakes.source.emit(arrival(`b${second}a`, 60 + second * 2))
        fakes.source.emit(arrival(`b${second}b`, 61 + second * 2))
      })
      await tick(1_000)
    }
    observer.disconnect()

    // One DOM update per window, never closer than 4 s.
    expect(updates.length).toBeGreaterThanOrEqual(10)
    expect(updates.length).toBeLessThanOrEqual(15)
    for (let i = 1; i < updates.length; i += 1) {
      expect((updates[i] ?? 0) - (updates[i - 1] ?? 0)).toBeGreaterThanOrEqual(4_000)
    }
    // Commits grouped by the instant they happened: none outside an update tick (Social
    // publishes a batch every second), and at most TWO at a tick. The second is Social's
    // card, not another update: each newly mounted `PostCard`'s header and body set their
    // post id from a callback ref (`useEnclosingPostId`), which React flushes before paint.
    // The live region's text (when a tick announces) lands in the same pair.
    const perInstant = new Map<number, number>()
    for (const instant of commits) perInstant.set(instant, (perInstant.get(instant) ?? 0) + 1)
    for (const [instant, count] of perInstant) {
      expect(updates).toContain(instant)
      expect(count).toBeLessThanOrEqual(2)
    }
    // Five slots at every update: the footprint never changes.
    expect([...slotCounts]).toEqual([5])
  })
})

describe('pause (WCAG 2.2.2), hold and announcements', () => {
  it('stops and restarts updates with a button; the list is aria-live off', async () => {
    await mount()
    await tick(4_000)
    expect(list()).toHaveAttribute('aria-live', 'off')
    fireEvent.click(screen.getByRole('button', { name: 'Pause updates' }))
    await emit(['new', 30])
    await tick(10_000)
    expect(shownIds()[0]).toBe('p6')
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
    expect(shownIds()[0]).toBe('new')
  })

  it('never moves a post under the pointer', async () => {
    await mount()
    await tick(4_000)
    fireEvent.pointerEnter(list())
    await emit(['new', 30])
    await tick(10_000)
    expect(shownIds()[0]).toBe('p6')
    fireEvent.pointerLeave(list())
    expect(shownIds()[0]).toBe('new')
  })

  it('never moves a post under focus', async () => {
    await mount()
    await tick(4_000)
    const open = screen.getAllByTestId('post-open-target')[0]
    if (!open) throw new Error('no card')
    act(() => open.focus())
    await emit(['new', 30])
    await tick(10_000)
    expect(shownIds()[0]).toBe('p6')
    expect(document.activeElement).toBe(open)
    act(() => open.blur())
    await tick(0)
    expect(shownIds()[0]).toBe('new')
  })

  it('blanks a focused post in place and moves focus to the list, not the page', async () => {
    await mount()
    const open = screen.getAllByTestId('post-open-target')[0]
    if (!open) throw new Error('no card')
    act(() => open.focus())
    // As a browser answers after keyboard use, when focus moves to the list by script.
    const matches = list().matches.bind(list())
    vi.spyOn(list(), 'matches').mockImplementation(
      selector => (selector === ':focus-visible' ? true : matches(selector)),
    )
    act(() => removedPosts.add('p6'))
    await tick(0)
    expect(shownIds()).toEqual(['p5', 'p4', 'p3', 'p2'])
    expect(list().querySelectorAll('li')).toHaveLength(5)
    expect(document.activeElement).toBe(list())
    // The refocus is not a hold: the next window applies.
    await tick(4_000)
    expect(shownIds()).toEqual(['p5', 'p4', 'p3', 'p2', 'p1'])
    expect(document.activeElement).toBe(list())
  })

  it('announces one polite summary, not each post, at most every 30 s', async () => {
    await mount()
    const announcer = screen.getByTestId('live-region-announcer')
    const messages: { text: string, at: number }[] = []
    const observer = new MutationObserver(() => {
      const text = announcer.textContent ?? ''
      if (text && text !== messages[messages.length - 1]?.text) {
        messages.push({ text, at: fakeNow() })
      }
    })
    observer.observe(announcer, { childList: true, subtree: true, characterData: true })
    // A post a second for 75 s.
    for (let second = 1; second <= 75; second += 1) {
      await emit([`n${second}`, 60 + second])
      await tick(700)
    }
    observer.disconnect()
    expect(announcer).toHaveAttribute('aria-live', 'polite')
    expect(messages.length).toBeGreaterThanOrEqual(2)
    expect(messages.length).toBeLessThanOrEqual(3)
    for (let i = 1; i < messages.length; i += 1) {
      expect((messages[i]?.at ?? 0) - (messages[i - 1]?.at ?? 0)).toBeGreaterThanOrEqual(30_000)
    }
    for (const { text } of messages) expect(text.trim()).toMatch(/^\d+ new posts?$/)
  })
})

describe('takedown after the post has left the source window (paused or held)', () => {
  /** 25 newer posts, so every shown post is far outside the 20-post read. */
  const flood = () =>
    emit(...Array.from({ length: 25 }, (_, i): [string, number] => [`f${i}`, 30 + i]))

  it('blanks it while paused', async () => {
    await mount()
    fireEvent.click(screen.getByRole('button', { name: 'Pause updates' }))
    await flood()
    await tick(10_000)
    expect(shownIds()).toEqual(['p6', 'p5', 'p4', 'p3', 'p2'])
    act(() => removedPosts.add('p4'))
    await tick(300)
    expect(shownIds()).toEqual(['p6', 'p5', 'p3', 'p2'])
    expect(list().querySelectorAll('li')).toHaveLength(5)
  })

  it('blanks it while the pointer is over the list', async () => {
    await mount()
    await tick(4_000)
    fireEvent.pointerEnter(list())
    await flood()
    await tick(10_000)
    act(() => removedPosts.add('p6'))
    await tick(300)
    expect(shownIds()).toEqual(['p5', 'p4', 'p3', 'p2'])
  })

  it('blanks it in useSocialExcerpt alone (the kiosk board)', async () => {
    const { result } = renderHook(() => useSocialExcerpt(), { wrapper: Providers })
    await tick(500)
    act(() => result.current.setPaused(true))
    await flood()
    act(() => removedPosts.add('p5'))
    await tick(300)
    expect(result.current.slots.map(slot => slot?.id ?? null))
      .toEqual(['p6', null, 'p4', 'p3', 'p2'])
  })

  it('keeps Resume on screen when every shown post is taken down while paused', async () => {
    await mount()
    fireEvent.click(screen.getByRole('button', { name: 'Pause updates' }))
    act(() => ['p6', 'p5', 'p4', 'p3', 'p2'].forEach(id => removedPosts.add(id)))
    await tick(300)
    expect(shownIds()).toEqual([])
    expect(screen.getByRole('button', { name: 'Resume' })).toBeInTheDocument()
  })
})

describe('one pause for both modules (WCAG 2.2.2)', () => {
  it('either button pauses and resumes both, and both show the same state', async () => {
    render(
      <Providers>
        <SocialStreamModule moduleId="socialStream" region="rail" trackClick={() => {}} />
        <TrendingModule moduleId="trending" region="rail" trackClick={() => {}} />
      </Providers>,
    )
    await tick(500)
    const buttons = () => screen.getAllByRole('button', { name: /pause updates|resume/i })
    expect(buttons().map(b => b.textContent)).toEqual(['Pause updates', 'Pause updates'])
    const trendingPause = buttons()[1]
    if (!trendingPause) throw new Error('no trending button')
    fireEvent.click(trendingPause)
    expect(buttons().map(b => b.textContent)).toEqual(['Resume', 'Resume'])
    await emit(['new', 30])
    await tick(10_000)
    expect(shownIds()[0]).toBe('p6')
    const streamResume = buttons()[0]
    if (!streamResume) throw new Error('no stream button')
    fireEvent.click(streamResume)
    expect(buttons().map(b => b.textContent)).toEqual(['Pause updates', 'Pause updates'])
    expect(shownIds()[0]).toBe('new')
  })
})

describe('a dialog opened from a card (portal to the body)', () => {
  it('keeps the card and the focus while posts arrive and another is taken down', async () => {
    fakes.resolveFeed.mockResolvedValue([
      ...BASELINE,
      post('edited', 8, { edited: { count: 1, scenarioTime: '2033-09-04T15:00:09.000Z' } }),
    ])
    await mount()
    await tick(4_000)
    const button = screen.getByTestId('post-edited')
    act(() => button.focus())
    act(() => {
      fireEvent.click(button)
    })
    await tick(100)
    const dialog = screen.getByRole('dialog')
    expect(dialog).toContainElement(document.activeElement as HTMLElement)

    await emit(['n1', 30], ['n2', 31], ['n3', 32], ['n4', 33], ['n5', 34])
    await tick(5_000)
    act(() => removedPosts.add('p6'))
    await tick(5_000)

    expect(shownIds()).toContain('edited')
    expect(shownIds()).not.toContain('p6')
    expect(screen.getByRole('dialog')).toContainElement(document.activeElement as HTMLElement)
  })
})

describe('focus moving within a dialog, with a browser\'s event order', () => {
  it('keeps the hold across a microtask checkpoint between focusout and focusin', async () => {
    fakes.resolveFeed.mockResolvedValue([
      ...BASELINE,
      post('edited', 8, { edited: { count: 1, scenarioTime: '2033-09-04T15:00:09.000Z' } }),
    ])
    await mount()
    await tick(4_000)
    const button = screen.getByTestId('post-edited')
    act(() => button.focus())
    act(() => {
      fireEvent.click(button)
    })
    await tick(100)
    const dialog = screen.getByRole('dialog')
    const close = within(dialog).getByRole('button', { name: 'Close' })
    // Queued while held, with the window long over: a release would apply it at once.
    await emit(['n1', 30], ['n2', 31], ['n3', 32], ['n4', 33], ['n5', 34])
    await tick(5_000)

    fireEvent.focusOut(dialog, { relatedTarget: close })
    // Microtasks run here in a browser; tasks do not.
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    fireEvent.focusIn(close)
    await tick(100)

    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(shownIds()).toContain('edited')
  })
})

describe('a mount with no stream refreshes its baseline', () => {
  const mountReadOnly = async () => {
    render(
      <Providers variant="readOnly">
        <SocialStreamModule moduleId="socialStream" region="rail" trackClick={() => {}} />
      </Providers>,
    )
    await tick(500)
  }

  it('shows posts published since the first read', async () => {
    await mountReadOnly()
    fakes.resolveFeed.mockResolvedValue([...BASELINE, post('fresh', 40)])
    await tick(30_000)
    expect(shownIds()).toEqual(['fresh', 'p6', 'p5', 'p4', 'p3'])
  })

  it('stays populated when more than 200 newer posts push everything off the page', async () => {
    await mountReadOnly()
    // The server's newest page: 200 posts, none of the first ones.
    fakes.resolveFeed.mockResolvedValue(
      Array.from({ length: 200 }, (_, i) => post(`n${i}`, 100 + i)),
    )
    await tick(30_000)
    await tick(5_000)
    expect(shownIds()).toEqual(['n199', 'n198', 'n197', 'n196', 'n195'])
  })
})

describe('a missed takedown stays gone', () => {
  const reconnect = async () => {
    act(() => fakes.hub.emit('Reconnecting'))
    act(() => fakes.hub.emit('Connected'))
    await tick(100)
  }

  it('does not come back when updates resume, though the source still holds it', async () => {
    await mount()
    fireEvent.click(screen.getByRole('button', { name: 'Pause updates' }))
    fakes.resolveFeed.mockResolvedValue(BASELINE.filter(entry => entry.id !== 'p4'))
    await reconnect()
    await tick(10_000)
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
    await tick(5_000)
    expect(shownIds()).toEqual(['p6', 'p5', 'p3', 'p2', 'p1'])
  })

  it('is found for a shown post that has left the 20-post source', async () => {
    await mount()
    fireEvent.click(screen.getByRole('button', { name: 'Pause updates' }))
    const newer = Array.from({ length: 25 }, (_, i): [string, number] => [`f${i}`, 30 + i])
    await emit(...newer)
    fakes.resolveFeed.mockResolvedValue([
      ...newer.map(([id, second]) => post(id, second)),
      ...BASELINE.filter(entry => entry.id !== 'p4'),
    ])
    await reconnect()
    expect(shownIds()).toEqual(['p6', 'p5', 'p3', 'p2'])
  })
})

describe('removals no push reported', () => {
  const without = (id: string) => BASELINE.filter(entry => entry.id !== id)

  it('drops a post missing from the re-read after a connection gap, even paused', async () => {
    await mount()
    fireEvent.click(screen.getByRole('button', { name: 'Pause updates' }))
    fakes.resolveFeed.mockResolvedValue(without('p4'))
    act(() => fakes.hub.emit('Reconnecting'))
    await tick(100)
    expect(shownIds()).toContain('p4')
    act(() => fakes.hub.emit('Connected'))
    await tick(100)
    expect(shownIds()).toEqual(['p6', 'p5', 'p3', 'p2'])
    expect(list().querySelectorAll('li')).toHaveLength(5)
  })

  it.each([
    ['every 30 s', () => tick(30_000)],
    ['on window focus', async () => {
      act(() => {
        window.dispatchEvent(new Event('focus'))
      })
      await tick(0)
    }],
  ])('a mount with no stream re-reads %s and drops a missing post', async (_name, trigger) => {
    render(
      <Providers variant="readOnly">
        <SocialStreamModule moduleId="socialStream" region="rail" trackClick={() => {}} />
      </Providers>,
    )
    await tick(500)
    expect(fakes.source.handlers.size).toBe(0)
    fireEvent.pointerEnter(list())
    fakes.resolveFeed.mockResolvedValue(without('p6'))
    await trigger()
    await tick(100)
    expect(shownIds()).toEqual(['p5', 'p4', 'p3', 'p2'])
  })
})

describe('emptying the list', () => {
  it('refills at once when every shown post is taken down, and stays mounted', async () => {
    await mount()
    act(() => ['p6', 'p5', 'p4', 'p3', 'p2'].forEach(id => removedPosts.add(id)))
    await tick(300)
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Latest from Pulse')
    expect(shownIds()).toEqual(['p1'])
  })

  it('a tap on empty list space does not freeze updates', async () => {
    await mount()
    await tick(4_000)
    // jsdom cannot tell a pointer focus from a keyboard one: say this one is not visible.
    const matches = list().matches.bind(list())
    vi.spyOn(list(), 'matches').mockImplementation(
      selector => (selector === ':focus-visible' ? false : matches(selector)),
    )
    act(() => list().focus())
    await emit(['new', 30])
    await tick(4_000)
    expect(shownIds()[0]).toBe('new')
  })
})

describe('sign-out', () => {
  it('forgets the pause with the session', () => {
    pauseStore.setPaused('ex-mock-0001', true)
    runSessionResets()
    expect(pauseStore.isPaused('ex-mock-0001')).toBe(false)
  })
})

describe('scenario time, isolation, accessibility', () => {
  it('shows each post scenario time (COR-053)', async () => {
    await mount()
    const times = list().querySelectorAll('time')
    expect(times).toHaveLength(5)
    expect(times[0]?.getAttribute('datetime')).toBe('2033-09-04T15:00:07.000Z')
  })

  it('reads only the session-scoped feed: one read, no exercise id', async () => {
    await mount()
    expect(fakes.resolveFeed).toHaveBeenCalledTimes(1)
    expect(fakes.resolveFeed).toHaveBeenCalledWith()
    expect(fakes.source.handlers.size).toBe(1)
  })

  it('is axe clean', async () => {
    const { container } = await mount()
    vi.useRealTimers()
    expect(await seriousAxeViolations(container)).toEqual([])
  })
})
