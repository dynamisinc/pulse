/**
 * features/social/pages/Feed.loadOlder.test.tsx
 * ---------------------------------------------------------------------------
 * "Load older posts" on the main feed (feeds-discovery/08, #345), over the mock store and the
 * real hooks: every post reachable once, the pill, the catch-up read when the stream missed
 * posts, take-downs, failure, and focus and announcements (NFR-001).
 */
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SessionProvider } from '@/core/auth'
import { ExerciseContextProvider } from '@/core/exerciseContext'
import { api } from '@/core/services/api'
import { getEmittedTelemetryEvents, resetTelemetryBuffer } from '@/core/telemetry'
import { ShellContextProvider } from '@/features/participant-shell/mountContract'
import type { Post } from '@/features/social'
import { FEED_PAGE_SIZE } from '../hooks/useFeed'
import { ownPostStore } from '../services/ownPostStore'
import { toParticipantView } from '../services/postService'
import { postStore } from '../services/postStore'
import { removedPosts } from '../services/removedPosts'
import { Feed } from './Feed'

const START = Date.parse('2033-09-05T00:00:00Z')
const PREFIX = 'older-'

/** Post `n`; five share each scenario instant, so page boundaries fall inside ties. */
function post(n: number): Post {
  return {
    id: `${PREFIX}${String(n).padStart(4, '0')}`,
    exerciseId: 'ex-mock-0001',
    authorPersonaId: 'persona-fairhavenwater',
    actingHumanId: 'human-simcell-utility',
    text: `Post number ${n}`,
    counts: { reply: 0, repost: 0, like: 0 },
    createdWallClock: '2026-07-01T00:00:00.000Z',
    scenarioTime: new Date(START + Math.floor(n / 5) * 60_000).toISOString(),
    origin: 'controller-as-persona',
  }
}

function seed(from: number, to: number) {
  for (let n = from; n <= to; n += 1) postStore.appendPost(post(n))
}

const shownIds = () => screen.queryAllByTestId('post-card')
  .map(card => card.getAttribute('data-post-id') ?? '')
  .filter(id => id.startsWith(PREFIX))
const expected = (from: number, to: number) =>
  Array.from({ length: from - to + 1 }, (_, index) => post(from - index).id)
const button = () => screen.findByTestId('feed-load-older')
const feedReads = (spy: { mock: { calls: unknown[][] } }) =>
  spy.mock.calls.filter(([url]) => url === '/feed').length

function renderFeed() {
  return render(
    <ExerciseContextProvider>
      <SessionProvider>
        <ShellContextProvider
          value={{ variant: 'full', scenarioNow: new Date('2033-09-06T15:00:00.000Z') }}
        >
          <Feed />
        </ShellContextProvider>
      </SessionProvider>
    </ExerciseContextProvider>,
  )
}

beforeEach(() => {
  resetTelemetryBuffer()
  HTMLElement.prototype.scrollIntoView = vi.fn()
})

afterEach(() => {
  vi.restoreAllMocks()
  postStore.resetForTests()
  removedPosts.resetForTests()
  ownPostStore.resetForTests()
  delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView
})

describe('Feed: load older posts', () => {
  it('shows 50 first, then every older post once, in order, across tied instants', async () => {
    seed(1, 113)
    const user = userEvent.setup()
    renderFeed()
    await button()
    expect(shownIds()).toEqual(expected(113, 113 - FEED_PAGE_SIZE + 1))
    const firstCard = screen.getAllByTestId('post-card')[0]

    await user.click(await button())
    await waitFor(() => expect(shownIds()).toHaveLength(100))
    await user.click(await button())
    await waitFor(() => expect(shownIds()).toEqual(expected(113, 1)))

    // The rows above are the same elements: nothing was rebuilt or moved.
    expect(screen.getAllByTestId('post-card')[0]).toBe(firstCard)
  })

  it('announces the number, keeps the posts out of a live region, and never drops focus', async () => {
    seed(1, 60)
    const user = userEvent.setup()
    renderFeed()
    const control = await button()
    act(() => control.focus())
    await user.keyboard('{Enter}')

    const end = await screen.findByText('No older posts.')
    expect(end).toHaveFocus()
    expect(screen.queryByTestId('feed-load-older')).not.toBeInTheDocument()
    expect(screen.getByTestId('feed-load-older-status')).toHaveTextContent(/^Loaded \d+ older posts$/)
    const list = screen.getByRole('list', { name: 'Older posts' })
    expect(list).not.toHaveAttribute('aria-live')
    expect(within(list).getAllByTestId('post-card').length).toBeGreaterThan(0)
  })

  it('offers nothing when the feed fits on one page', async () => {
    renderFeed()
    await screen.findAllByTestId('post-card')
    expect(screen.queryByTestId('feed-load-older')).not.toBeInTheDocument()
  })

  it('says a failed page failed, keeps what is loaded, and retries', async () => {
    seed(1, 60)
    const user = userEvent.setup()
    renderFeed()
    await button()
    vi.spyOn(api, 'get').mockRejectedValueOnce(new Error('boom'))
    await user.click(await button())
    expect(await screen.findByRole('alert')).toHaveTextContent('Older posts couldn’t be loaded.')
    expect(shownIds()).toHaveLength(FEED_PAGE_SIZE)

    await user.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(shownIds()).toHaveLength(60))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('takes a removed post out of an older page at once', async () => {
    seed(1, 60)
    const user = userEvent.setup()
    renderFeed()
    await user.click(await button())
    await waitFor(() => expect(shownIds()).toContain(post(3).id))
    act(() => { removedPosts.add(post(3).id) })
    expect(shownIds()).not.toContain(post(3).id)
    expect(shownIds()).toHaveLength(59)
  })
})

describe('Feed: the viewer’s own older post', () => {
  it('stays in its place in time when the feed is mounted again', async () => {
    seed(1, 60)
    const own = { ...post(5), id: `${PREFIX}own`, authorPersonaId: 'persona-dreyes_fh' }
    postStore.appendPost(own)
    ownPostStore.add(toParticipantView(own))
    const user = userEvent.setup()
    renderFeed()
    await button()
    expect(shownIds()).not.toContain(own.id)
    await user.click(await button())
    await waitFor(() => expect(shownIds()).toContain(own.id))
    expect(shownIds().indexOf(own.id)).toBeGreaterThan(50)
  })
})

describe('Feed: the pill with older pages loaded', () => {
  it('puts arrivals on top and leaves the older pages alone, with no new read', async () => {
    seed(1, 60)
    const user = userEvent.setup()
    renderFeed()
    await user.click(await button())
    await waitFor(() => expect(shownIds()).toHaveLength(60))
    const get = vi.spyOn(api, 'get')

    act(() => seed(61, 63))
    expect(shownIds()).toHaveLength(60)
    await user.click(await screen.findByTestId('new-posts-pill'))
    expect(shownIds()).toEqual(expected(63, 1))
    expect(feedReads(get)).toBe(0)
  })

  it('reads a fresh first page when more waited than the pill holds, leaving no hole', async () => {
    seed(1, 60)
    const user = userEvent.setup()
    renderFeed()
    await user.click(await button())
    await waitFor(() => expect(shownIds()).toHaveLength(60))

    // 232 arrivals: the buffer keeps 200, so 32 were evicted. The fresh page ends inside a tie,
    // and the tied posts still waiting must go below it, not on top.
    act(() => seed(61, 292))
    await user.click(await screen.findByTestId('new-posts-pill'))
    await waitFor(() => expect(shownIds()).toEqual(expected(292, 243)))
    expect(screen.queryByTestId('new-posts-pill')).not.toBeInTheDocument()
    const loads = getEmittedTelemetryEvents()
      .filter(event => event.payload !== undefined && 'newPostsLoaded' in event.payload)
    expect(loads.map(event => event.payload)).toEqual([{ newPostsLoaded: FEED_PAGE_SIZE }])

    for (let shown = 100; shown <= 250; shown += 50) {
      await user.click(await button())
      await waitFor(() => expect(shownIds()).toHaveLength(shown))
    }
    await user.click(await button())
    await waitFor(() => expect(shownIds()).toEqual(expected(292, 1)))
  }, 60_000)

  it('loads what the pill holds when the fresh read fails, and catches up on the next tap', async () => {
    seed(1, 60)
    const user = userEvent.setup()
    renderFeed()
    await button()
    act(() => seed(61, 265))
    vi.spyOn(api, 'get').mockRejectedValueOnce(new Error('boom'))
    await user.click(await screen.findByTestId('new-posts-pill'))
    await waitFor(() => expect(shownIds()[0]).toBe(post(265).id))
    expect(shownIds()).toHaveLength(FEED_PAGE_SIZE + 200)

    act(() => seed(266, 266))
    await user.click(await screen.findByTestId('new-posts-pill'))
    await waitFor(() => expect(shownIds()).toEqual(expected(266, 217)))
  }, 60_000)
})
