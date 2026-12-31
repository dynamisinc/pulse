/**
 * test/takedownOutsideSocial.test.tsx
 * ---------------------------------------------------------------------------
 * A post taken down while the participant is NOT on Social, with a good connection (CTL-025,
 * #462). The server pushes `PostRemoved` once and never again, so it has to be heard on every
 * channel: what outlives a visit to Social (the participant's own posts, cached profile pages)
 * would otherwise bring the post back. Live build: the real Social channel, stores and shared
 * connection over a fake hub, and a scripted API. The connection is open throughout, as the shell
 * keeps it. The "return" tests also fail if the post is in the document at ANY moment after it.
 * The feed, threads and notifications read again on return: their tests only guard that.
 */
import { useEffect } from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes, useNavigate, type NavigateFunction } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AxiosResponse } from 'axios'
import { runSessionResets } from '@/core/auth/sessionReset'
import { clearTokens, setTokens } from '@/core/auth/tokenStore'
import type { ManagedRealtimeConnection } from '@/core/realtime/connection'
import { api } from '@/core/services/api'
import { queryClient } from '@/core/services/queryClient'
import type { FakeTransport } from './fakeHubConnection'

const shared = vi.hoisted(() => ({ transport: null as FakeTransport | null }))

vi.mock('@/core/config/mockData', () => ({ USE_MOCK_DATA: false }))
vi.mock('@/core/realtime/connection', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/realtime/connection')>()),
  get realtimeConnection(): ManagedRealtimeConnection {
    if (shared.transport === null) throw new Error('no transport yet')
    return shared.transport.connection
  },
}))

const { createFakeTransport } = await import('./fakeHubConnection')
const transport = shared.transport = createFakeTransport()
const { SessionProvider } = await import('@/core/auth')
const { ExerciseContextProvider } = await import('@/core/exerciseContext')
const { EmbeddedPost } = await import('@/features/news/body/EmbeddedPost')
const { BrandThemeProvider } = await import('@/features/participant-shell/BrandThemeProvider')
const { ShellContextProvider } = await import('@/features/participant-shell/mountContract')
const { SocialChannel } = await import('@/features/social')
const { ownPostStore } = await import('@/features/social/services/ownPostStore')
const { removedPosts } = await import('@/features/social/services/removedPosts')

const openedByLoading = transport.fakes.length

const persona = (id: string, handle: string, displayName: string) => ({
  id, exerciseId: 'ex-1', displayName, handle, kind: 'human', verified: false, initials: 'XX',
  avatarColor: '#456', audienceBand: 'local', followerCount: 10, joinedAt: '2033-01-01T00:00:00Z',
})
const CAST = [persona('me', 'me_fh', 'Me Reader'), persona('water', 'water_fh', 'Water Watcher')]

const post = (id: string, minute: number, author = 'water', extra: object = {}) => ({
  id,
  authorPersonaId: author,
  text: `text of ${id}`,
  scenarioTime: `2033-09-04T12:${String(minute).padStart(2, '0')}:00Z`,
  counts: { reply: 0, repost: 0, like: 0 },
  ...extra,
})
type WirePost = ReturnType<typeof post> & { inReplyTo?: { postId: string } }

let onServer: WirePost[]
let readOnly: boolean
let navigate: NavigateFunction

/** The server: it lists nothing that is taken down, except a reply's tombstone in its thread. */
function answer(url: string, params: { includeReplies?: boolean } = {}): unknown {
  if (url === '/session') {
    return {
      exerciseId: 'ex-1', personId: null, world: 'participant', scope: 'exercise', isLead: false,
      accountId: 'a1', actingHumanId: 'h1', personaId: 'me', role: 'participant',
      isReadOnly: readOnly, expiresAt: '2099-01-01T00:00:00Z',
    }
  }
  if (url === '/exercise-context') {
    return { exerciseId: 'ex-1', exerciseName: 'E', timeZone: 'America/New_York', status: 'live' }
  }
  if (url === '/personas') return CAST
  if (url === '/feed') {
    return onServer.filter(({ inReplyTo }) => params.includeReplies || !inReplyTo).reverse()
  }
  const profile = /^\/personas\/([^/]+)\/posts$/.exec(url)
  if (profile) return onServer.filter(held => held.authorPersonaId === profile[1]).reverse()
  const thread = /^\/threads\/(.+)$/.exec(url)
  if (thread) {
    return {
      ancestors: [],
      focused: onServer.find(({ id }) => id === thread[1]) ?? null,
      replies: onServer.filter(({ inReplyTo }) => inReplyTo?.postId === thread[1])
        .map(reply => ({ ...reply, replyToPersonaId: 'water', status: 'visible' })),
    }
  }
  return undefined
}

function Navigator() {
  const go = useNavigate()
  useEffect(() => { navigate = go })
  return null
}

/** The participant app from the shell down: Social, and one other channel. */
function app(path: string) {
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <Navigator />
        <ExerciseContextProvider>
          <SessionProvider>
            <ShellContextProvider
              value={{
                variant: readOnly ? 'readOnly' : 'full',
                scenarioNow: new Date('2033-09-04T15:00:00Z'),
              }}
            >
              <BrandThemeProvider>
                <Routes>
                  <Route path="/news" element={<EmbeddedPost postId="embedded" />} />
                  <Route path="*" element={<SocialChannel />} />
                </Routes>
              </BrandThemeProvider>
            </ShellContextProvider>
          </SessionProvider>
        </ExerciseContextProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const go = (path: string) => act(async () => { await navigate(path) })
const settled = (id: string) => screen.findByText(`text of ${id}`)

/** A controller takes the post down: the server forgets it and tells every open page, once. */
function takeDown(id: string) {
  onServer = onServer.filter(held => held.id !== id)
  act(() => transport.latest().emit('PostRemoved', { postId: id }))
}

/** Whether `id` is in the document at any moment from now on. */
function watchFor(id: string) {
  const showing = () => document.body.textContent.includes(`text of ${id}`)
  let seen = showing()
  const observer = new MutationObserver(() => { seen ||= showing() })
  observer.observe(document.body, { childList: true, subtree: true, characterData: true })
  return () => {
    observer.disconnect()
    return seen
  }
}

/** Opens `path`, leaves for News, takes `id` down there and comes back to `path`. */
async function awayAndBack(path: string, id: string, staying: string) {
  app(path)
  await settled(staying)
  await settled(id)
  await go('/news')
  expect(screen.queryByTestId('social-channel')).toBeNull()
  takeDown(id)
  const everShown = watchFor(id)
  await go(path)
  await settled(staying)
  // Longer than any read of the page still in flight.
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
  expect(everShown()).toBe(false)
}

beforeEach(async () => {
  readOnly = false
  setTokens({ token: 'token', refreshToken: 'refresh' }, { persist: true })
  onServer = [
    post('kept', 1),
    post('theirs', 2),
    post('embedded', 3),
    post('my-kept', 4, 'me'),
    post('mine', 5, 'me'),
    post('reply', 6, 'water', { inReplyTo: { postId: 'my-kept', authorHandle: 'me_fh' } }),
    post('my-reply', 7, 'me', { inReplyTo: { postId: 'kept', authorHandle: 'water_fh' } }),
  ]
  vi.spyOn(api, 'get').mockImplementation((url, config) => {
    const data = answer(url, config?.params as object)
    return data === undefined
      ? Promise.reject(new Error(`404 ${url}`))
      : Promise.resolve({ data } as AxiosResponse)
  })
  HTMLElement.prototype.scrollIntoView = vi.fn()
  transport.connection.subscribe('AlertRaised', () => {})
  await transport.connection.start()
})
afterEach(async () => {
  await transport.connection.stop()
  runSessionResets()
  removedPosts.reset()
  ownPostStore.reset()
  queryClient.clear()
  clearTokens()
  localStorage.clear()
  vi.restoreAllMocks()
})

it('loading the app asks for no connection: a page without live data has none', () => {
  expect(openedByLoading).toBe(0)
})

it('the feed: somebody else\'s post', () => awayAndBack('/home', 'theirs', 'kept'))

it('the feed: the participant\'s own post, just published', async () => {
  ownPostStore.add(post('mine', 5, 'me'))
  await awayAndBack('/home', 'mine', 'kept')
})

it('a profile: somebody else\'s post', () => awayAndBack('/water_fh', 'theirs', 'kept'))

it('a profile: the participant\'s own', () => awayAndBack('/me_fh', 'mine', 'my-kept'))

it('a thread: somebody else\'s reply', () =>
  awayAndBack('/me_fh/status/my-kept', 'reply', 'my-kept'))

it('a thread: the participant\'s own reply', () =>
  awayAndBack('/water_fh/status/kept', 'my-reply', 'kept'))

it('the notifications list: a reply to the participant', async () => {
  onServer.push(post('later', 8, 'water', { inReplyTo: { postId: 'mine', authorHandle: 'me_fh' } }))
  await awayAndBack('/notifications', 'reply', 'later')
})

it('a post shown in a news story leaves it at once', async () => {
  app('/news')
  await settled('embedded')
  takeDown('embedded')
  await waitFor(() => expect(screen.queryByText('text of embedded')).toBeNull())
})

it('a read-only observer, who opens no stream, on the feed itself', async () => {
  readOnly = true
  app('/home')
  await settled('theirs')
  takeDown('theirs')
  await waitFor(() => expect(screen.queryByText('text of theirs')).toBeNull())
  expect(screen.getByText('text of kept')).toBeInTheDocument()
})
