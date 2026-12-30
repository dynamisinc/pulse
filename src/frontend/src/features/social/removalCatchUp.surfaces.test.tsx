/**
 * features/social/removalCatchUp.surfaces.test.tsx
 * ---------------------------------------------------------------------------
 * A post taken down while the reader was offline leaves EVERY place it can still show when the
 * connection returns, without a reload (CTL-025, #462 items 3 and 5). Real pages and hooks over the
 * mock store; only the connection is a fake. Each test takes posts down with no push, as an outage
 * does, and pins the reader's place: the rows that stay are the same DOM nodes and no loading state
 * shows. The service's own rules: `services/removalCatchUp.test.ts`. The app-wide wiring:
 * `src/test/removedDuringOutage.test.tsx`.
 */
import type { ReactElement } from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { AxiosRequestConfig } from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SessionProvider } from '@/core/auth'
import { ExerciseContextProvider } from '@/core/exerciseContext'
import { HubConnectionState } from '@/core/realtime/connection'
import type { RealtimeStateListener } from '@/core/realtime/connection'
import { api } from '@/core/services/api'
import { ShellContextProvider } from '@/features/participant-shell/mountContract'
import { toParticipantView, type Post } from '@/features/social'
import { ThreadView } from './components/ThreadView'
import { renderExplore, resetExplore } from './explore/exploreTestUtils'
import { SearchBox } from './explore/SearchBox'
import { usePostById } from './hooks/usePostById'
import { SocialDirectoryProvider } from './layout/SocialDirectoryProvider'
import { createNotificationsStore } from './notifications/notificationsStore'
import { Feed } from './pages/Feed'
import { HashtagFeed } from './pages/HashtagFeed'
import { Profile } from './pages/Profile'
import { recordMockPersonalPin, resetMockPins } from './pinned/mockPins'
import { PinnedFeed } from './pinned/PinnedFeed'
import { resolveFeed, setMockFollowingForTests } from './services/feedService'
import { heldPosts } from './services/heldPosts'
import { ownPostStore } from './services/ownPostStore'
import { postStore } from './services/postStore'
import { createRemovalCatchUp, type RemovalCatchUp } from './services/removalCatchUp'
import { removedPosts } from './services/removedPosts'

const WATER_ID = 'persona-fairhavenwater'
const OWN_ID = 'persona-dreyes_fh' // the mock viewer
const START = Date.parse('2033-09-05T00:00:00Z')

let listener: RealtimeStateListener
let state: HubConnectionState
let catchUp: RemovalCatchUp

const go = (next: HubConnectionState) => {
  state = next
  act(() => listener(next))
}

/** The connection drops, the posts are taken down with nobody told, and it comes back. */
function outage(...takenDown: string[]) {
  go(HubConnectionState.Reconnecting)
  for (const id of takenDown) postStore.removePost(id)
  go(HubConnectionState.Connected)
}

function post(id: string, minute: number, extra: Partial<Post> = {}): Post {
  return {
    id,
    exerciseId: 'ex-mock-0001',
    authorPersonaId: WATER_ID,
    actingHumanId: 'human-simcell-utility',
    text: `text of ${id}`,
    counts: { reply: 0, repost: 0, like: 0 },
    createdWallClock: '2026-07-01T00:00:00.000Z',
    scenarioTime: new Date(START + minute * 60_000).toISOString(),
    origin: 'controller-as-persona',
    ...extra,
  }
}

/** Posts `prefix-001` (oldest) to `prefix-count`, one a minute. */
function seed(prefix: string, count: number, extra: Partial<Post> = {}) {
  for (let n = 1; n <= count; n += 1) {
    postStore.appendPost(post(`${prefix}-${String(n).padStart(3, '0')}`, n, extra))
  }
}

function show(ui: ReactElement) {
  return render(
    <ExerciseContextProvider>
      <SessionProvider>
        <ShellContextProvider
          value={{ variant: 'full', scenarioNow: new Date('2033-09-06T15:00:00.000Z') }}
        >
          <SocialDirectoryProvider>{ui}</SocialDirectoryProvider>
        </ShellContextProvider>
      </SessionProvider>
    </ExerciseContextProvider>,
  )
}

const cards = () => screen.queryAllByTestId('post-card')
const shown = () => cards().map(card => card.getAttribute('data-post-id'))
const waitGone = (...ids: string[]) =>
  waitFor(() => { for (const id of ids) expect(shown()).not.toContain(id) }, { timeout: 4000 })

/**
 * Watches for a flash: any moment with fewer rows than `atLeast`, or a row that was replaced
 * rather than kept. Call the result once the removal has landed.
 */
function watchPlace(atLeast: number) {
  const before = new Map(cards().map(card => [card.getAttribute('data-post-id'), card]))
  let fewest = before.size
  const observer = new MutationObserver(() => { fewest = Math.min(fewest, cards().length) })
  observer.observe(document.body, { childList: true, subtree: true })
  return () => {
    observer.disconnect()
    expect(fewest).toBeGreaterThanOrEqual(atLeast)
    for (const card of cards()) {
      const held = before.get(card.getAttribute('data-post-id'))
      if (held !== undefined) expect(card).toBe(held)
    }
  }
}

beforeEach(() => {
  vi.spyOn(Math, 'random').mockReturnValue(0)
  HTMLElement.prototype.scrollIntoView = vi.fn()
  state = HubConnectionState.Connected
  catchUp = createRemovalCatchUp({
    connection: {
      get state() { return state },
      onStateChange: next => { listener = next; return () => {} },
    },
    readPage: page => resolveFeed('all', { includeReplies: true, page }),
    held: heldPosts,
    removed: removedPosts,
    canRead: () => true,
  })
})
afterEach(() => {
  catchUp.reset()
  vi.restoreAllMocks()
  resetExplore()
  postStore.resetForTests()
  removedPosts.resetForTests()
  ownPostStore.resetForTests()
  resetMockPins()
  setMockFollowingForTests(undefined)
  delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView
})

describe('the main feed', () => {
  it('first page and a page loaded with "Load older": rows leave in place', async () => {
    seed('home', 80)
    const user = userEvent.setup()
    show(<Feed />)
    await user.click(await screen.findByTestId('feed-load-older'))
    await waitFor(() => expect(shown()).toContain('home-001'))
    const rows = shown().length
    const placeKept = watchPlace(rows - 2)

    outage('home-078', 'home-010')
    await waitGone('home-078', 'home-010')
    expect(shown()).toHaveLength(rows - 2)
    placeKept()
    expect(HTMLElement.prototype.scrollIntoView).not.toHaveBeenCalled()
  }, 30_000)

  it('behind the "new posts" button: the count drops and a tap does not show it', async () => {
    const user = userEvent.setup()
    show(<Feed />)
    await waitFor(() => expect(cards().length).toBeGreaterThan(0))
    act(() => {
      postStore.appendPost(post('waiting-1', 1))
      postStore.appendPost(post('waiting-2', 2))
    })
    expect(await screen.findByRole('button', { name: /2 new posts/i })).toBeInTheDocument()

    outage('waiting-1')
    await user.click(await screen.findByRole('button', { name: /1 new post/i }, { timeout: 4000 }))
    await waitFor(() => expect(shown()).toContain('waiting-2'))
    expect(shown()).not.toContain('waiting-1')
  }, 30_000)

  it('loaded from the "new posts" button, and the reader\'s own', async () => {
    const user = userEvent.setup()
    show(<Feed />)
    await waitFor(() => expect(cards().length).toBeGreaterThan(0))
    act(() => postStore.appendPost(post('tapped', 1)))
    await user.click(await screen.findByRole('button', { name: /1 new post/i }))
    const own = post('own-post', 2, { authorPersonaId: OWN_ID })
    act(() => {
      postStore.appendPost(own)
      ownPostStore.add(toParticipantView(own))
    })
    await waitFor(() => expect(shown()).toEqual(expect.arrayContaining(['tapped', 'own-post'])))

    outage('tapped', 'own-post')
    await waitGone('tapped', 'own-post')
  }, 30_000)

  it('Following', async () => {
    setMockFollowingForTests([WATER_ID])
    seed('followed', 3)
    show(<Feed scope="following" />)
    await waitFor(() => expect(shown()).toContain('followed-002'))
    const rows = shown().length
    // Unfollowing is not a removal: the others stay although Following no longer lists them.
    setMockFollowingForTests([])
    outage('followed-002')
    await waitGone('followed-002')
    expect(shown()).toHaveLength(rows - 1)
  }, 30_000)
})

it('a hashtag page, its older posts included', async () => {
  seed('tagged', 103, { text: 'Update #PageTag' })
  const user = userEvent.setup()
  show(<HashtagFeed tag="pagetag" />)
  await user.click(await screen.findByTestId('hashtag-load-older'))
  await waitFor(() => expect(shown()).toHaveLength(103))
  const placeKept = watchPlace(101)

  outage('tagged-100', 'tagged-002')
  await waitGone('tagged-100', 'tagged-002')
  expect(shown()).toHaveLength(101)
  placeKept()
}, 30_000)

describe('search', () => {
  const results = () => screen.queryAllByTestId('search-post')

  it('the posts already loaded', async () => {
    seed('found', 3, { text: 'zephyr sighting' })
    const user = userEvent.setup()
    renderExplore(<SearchBox />)
    await user.type(await screen.findByRole('searchbox'), 'zephyr')
    await waitFor(() => expect(results()).toHaveLength(3), { timeout: 4000 })

    outage('found-002')
    await waitFor(() => expect(results()).toHaveLength(2), { timeout: 4000 })
  }, 30_000)

  it('older posts the server found', async () => {
    seed('found', 53, { text: 'zephyr sighting' })
    const real = api.get.bind(api)
    // The baseline Explore loads holds none of them.
    vi.spyOn(api, 'get').mockImplementation((async (url: string, config?: AxiosRequestConfig) => {
      const params = config?.params as Record<string, unknown> | undefined
      return url === '/feed' && params === undefined ? { data: [], status: 200 } : real(url, config)
    }) as typeof api.get)
    const user = userEvent.setup()
    renderExplore(<SearchBox />)
    await user.type(await screen.findByRole('searchbox'), 'zephyr')
    await waitFor(() => expect(results()).toHaveLength(50), { timeout: 4000 })
    await user.click(screen.getByRole('button', { name: 'Load older results' }))
    await waitFor(() => expect(results()).toHaveLength(53))

    outage('found-001', 'found-052')
    await waitFor(() => expect(results()).toHaveLength(51), { timeout: 4000 })
  }, 30_000)
})

describe('a profile', () => {
  it('Posts, older ones included', async () => {
    seed('posted', 23)
    const user = userEvent.setup()
    show(<Profile personaId={WATER_ID} />)
    await user.click(await screen.findByTestId('profile-load-older'))
    await waitFor(() => expect(shown()).toContain('posted-001'))
    const rows = shown().length
    const placeKept = watchPlace(rows - 2)

    outage('posted-001', 'posted-022')
    await waitGone('posted-001', 'posted-022')
    expect(shown()).toHaveLength(rows - 2)
    placeKept()
  }, 30_000)

  it('Posts & replies', async () => {
    seed('replied', 3, { inReplyTo: { postId: 'elsewhere', authorHandle: 'someone' } })
    const user = userEvent.setup()
    show(<Profile personaId={WATER_ID} />)
    await user.click(await screen.findByRole('tab', { name: 'Posts & replies' }))
    await waitFor(() => expect(shown()).toContain('replied-002'))
    outage('replied-002')
    await waitGone('replied-002')
    expect(shown()).toContain('replied-001')
  }, 30_000)

  it('Likes', async () => {
    seed('liked', 3, { viewer: { liked: true, reposted: false } })
    const user = userEvent.setup()
    show(<Profile personaId={OWN_ID} />)
    await user.click(await screen.findByRole('tab', { name: 'Likes' }))
    await waitFor(() => expect(shown()).toContain('liked-002'))
    outage('liked-002')
    await waitGone('liked-002')
    expect(shown()).toContain('liked-001')
  }, 30_000)
})

describe('an open thread', () => {
  const replyTo = (parentId: string) =>
    ({ inReplyTo: { postId: parentId, authorHandle: 'FairhavenWater' } })

  beforeEach(() => {
    postStore.appendPost(post('root', 1))
    postStore.appendPost(post('middle', 2, replyTo('root')))
    postStore.appendPost(post('focus', 3, replyTo('middle')))
    postStore.appendPost(post('reply-1', 4, replyTo('focus')))
    postStore.appendPost(post('reply-2', 5, replyTo('focus')))
  })
  async function open() {
    show(<ThreadView focusedPostId="focus" />)
    await waitFor(() => expect(shown()).toContain('reply-2'))
    act(() => postStore.appendPost(post('reply-live', 6, replyTo('focus'))))
    await waitFor(() => expect(shown()).toContain('reply-live'))
  }

  it('a reply, fetched or live, becomes the usual notice', async () => {
    await open()
    const kept = cards().find(card => card.getAttribute('data-post-id') === 'reply-2')
    outage('reply-1', 'reply-live')
    await waitGone('reply-1', 'reply-live')
    expect(screen.getAllByTestId('thread-tombstone')).toHaveLength(2)
    expect(document.body).not.toHaveTextContent('text of reply-1')
    expect(cards().find(card => card.getAttribute('data-post-id') === 'reply-2')).toBe(kept)
  }, 30_000)

  it('a post above it goes', async () => {
    await open()
    outage('root')
    await waitGone('root')
    expect(shown()).toEqual(expect.arrayContaining(['focus', 'reply-1']))
  }, 30_000)

  it('the post itself: the thread is unavailable, and focus stays in the region', async () => {
    await open()
    screen.getByRole('textbox').focus()
    outage('focus')
    // On screen, and in the live region below.
    expect(await screen.findAllByText('This post is no longer available.', {}, { timeout: 4000 }))
      .toHaveLength(2)
    expect(cards()).toHaveLength(0)
    expect(screen.getByTestId('thread-view')).toHaveFocus()
    expect(screen.getByTestId('thread-live-region'))
      .toHaveTextContent('This post is no longer available.')
  }, 30_000)
})

it('the Pinned tab', async () => {
  seed('pinned', 3)
  recordMockPersonalPin('pinned-001', true)
  recordMockPersonalPin('pinned-002', true)
  show(<PinnedFeed pinChangeSource={{ subscribePinChanged: () => () => {} }} />)
  await waitFor(() => expect(shown()).toEqual(expect.arrayContaining(['pinned-001', 'pinned-002'])))
  outage('pinned-001')
  await waitGone('pinned-001')
  expect(shown()).toContain('pinned-002')
}, 30_000)

it('a post embedded in a news story', async () => {
  seed('embedded', 1)
  function Embedded() {
    return <output>{usePostById('embedded-001').status}</output>
  }
  show(<Embedded />)
  expect(await screen.findByText('ready')).toBeInTheDocument()
  outage('embedded-001')
  expect(await screen.findByText('unavailable', {}, { timeout: 4000 })).toBeInTheDocument()
}, 30_000)

it('notifications: a reply, and one of the reader\'s own posts', async () => {
  const mine = (id: string, minute: number) => post(id, minute, { authorPersonaId: OWN_ID })
  const replyTo = (postId: string) => ({ inReplyTo: { postId, authorHandle: 'dreyes_fh' } })
  postStore.appendPost(mine('mine-1', 1))
  postStore.appendPost(mine('mine-2', 2))
  postStore.appendPost(post('answer-1', 3, replyTo('mine-1')))
  postStore.appendPost(post('answer-2', 4, replyTo('mine-2')))
  postStore.appendPost(post('answer-3', 5, replyTo('mine-2')))
  const store = createNotificationsStore({
    fetchFeed: () => resolveFeed('all', { includeReplies: true }),
    readJitterMs: 0,
  })
  const stop = store.start({ personaId: OWN_ID, handle: 'dreyes_fh', accountId: 'a', exerciseId: 'e' })
  const subjects = () => store.getSnapshot().items
    .filter(item => item.type === 'reply')
    .map(item => `${item.subjectPostId}:${item.count}`)
  try {
    await waitFor(() => expect(subjects().sort()).toEqual(['mine-1:1', 'mine-2:2']))
    outage('mine-1', 'answer-3')
    await waitFor(() => expect(subjects()).toEqual(['mine-2:1']), { timeout: 4000 })
  } finally {
    stop()
  }
}, 30_000)
