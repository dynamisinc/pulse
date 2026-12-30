/**
 * test/removedDuringOutage.test.tsx
 * ---------------------------------------------------------------------------
 * The app-wide wiring of the removal catch-up in a live build (bottom of `realtimeFeed.ts`): the
 * REAL shared connection over fake hub connections, the real feed read, and the stores every
 * surface reads (CTL-025, #462; COR-001). What each surface does with the answer:
 * `features/social/removalCatchUp.surfaces.test.tsx`.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AxiosRequestConfig, AxiosResponse } from 'axios'
import { runSessionResets } from '@/core/auth/sessionReset'
import { clearTokens, SESSION_MARKER_KEY, setTokens } from '@/core/auth/tokenStore'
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
const { heldPosts } = await import('@/features/social/services/heldPosts')
const { removedPosts } = await import('@/features/social/services/removedPosts')
await import('@/features/social/services/realtimeFeed')

const post = (id: string, minute: number) => ({
  id,
  authorPersonaId: 'persona-1',
  text: id,
  scenarioTime: `2033-09-04T12:0${minute}:00Z`,
  counts: { reply: 0, repost: 0, like: 0 },
})
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

let onServer: readonly ReturnType<typeof post>[]
let release: () => void

beforeEach(async () => {
  vi.useFakeTimers()
  setTokens({ token: 'token', refreshToken: 'refresh' }, { persist: true })
  onServer = [post('b', 2), post('a', 1)]
  vi.spyOn(api, 'get').mockImplementation(() =>
    Promise.resolve({ data: onServer } as AxiosResponse))
  transport.connection.subscribe('PostRemoved', () => {})
  await transport.connection.start()
  const held = onServer
  release = heldPosts.register(() => held)
})
afterEach(async () => {
  release()
  await transport.connection.stop()
  runSessionResets()
  removedPosts.reset()
  queryClient.clear()
  clearTokens()
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('records a post taken down during the outage, from one read of every post', async () => {
  transport.latest().triggerReconnecting()
  onServer = [post('b', 2)]
  transport.latest().triggerReconnected()
  await pass(2_000)

  expect([...removedPosts.getAll()]).toEqual(['a'])
  const calls = vi.mocked(api.get).mock.calls
  expect(calls).toHaveLength(1)
  const [url, config] = calls[0] as [string, AxiosRequestConfig]
  expect(url).toBe('/feed')
  // No exercise, no scope: the session says whose posts these are (COR-001).
  expect(config.params).toEqual({
    includeReplies: true, take: 52, before: '2033-09-04T12:02:00.001Z',
  })
})

it('a malformed page removes nothing', async () => {
  transport.latest().triggerReconnecting()
  onServer = [{ ...post('b', 2), counts: undefined } as never]
  transport.latest().triggerReconnected()
  await pass(30_000)
  expect(removedPosts.getAll().size).toBe(0)
})

it('forgets cached profile pages nobody has open', async () => {
  queryClient.setQueryData(['social', 'persona-posts', 'ex-1', 'persona-1'], { pages: [] })
  queryClient.setQueryData(['news'], 'kept')
  transport.latest().triggerReconnecting()
  transport.latest().triggerReconnected()
  await pass(2_000)
  expect(queryClient.getQueryCache().getAll().map(({ queryKey }) => queryKey)).toEqual([['news']])
})

it('another tab\'s sign-in into another exercise removes nothing here', async () => {
  transport.latest().triggerReconnecting()
  onServer = []
  transport.latest().triggerReconnected()
  localStorage.setItem(SESSION_MARKER_KEY, 'someone-else')
  await pass(30_000)
  expect(api.get).not.toHaveBeenCalled()
  expect(removedPosts.getAll().size).toBe(0)
})

it('a session reset forgets the outage', async () => {
  transport.latest().triggerReconnecting()
  onServer = []
  transport.latest().triggerReconnected()
  runSessionResets()
  await pass(30_000)
  expect(api.get).not.toHaveBeenCalled()
})
