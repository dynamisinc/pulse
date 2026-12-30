/**
 * features/social/services/realtimeFeed.removedWiring.test.ts
 * ---------------------------------------------------------------------------
 * The app-wide `realtimeFeed` singleton is wired to the session's `removedPosts` store
 * (demo-polish C5, story 22): a valid `PostRemoved { postId }` on the SHARED connection records
 * the id, a malformed one records nothing - which is what `<Feed>` and the Explore baseline
 * react to - whether or not the feed is started. An isolated `createRealtimeFeed()` (the unit
 * tests' kind) writes to NO global state.
 *
 * The shared connection is replaced by a controllable fake at the module boundary
 * (`@/core/realtime/connection`); everything else is real.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HubConnectionState } from '@/core/realtime/connection'
import type { RealtimeConnection, RealtimeEventHandler } from '@/core/realtime/connection'

const handlers = vi.hoisted(() => new Map<string, Set<RealtimeEventHandler>>())

vi.mock('@/core/config/mockData', () => ({ USE_MOCK_DATA: false }))
vi.mock('@/core/realtime/connection', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/realtime/connection')>()
  const fake: RealtimeConnection = {
    state: actual.HubConnectionState.Disconnected,
    subscribe(eventName, handler) {
      const set = handlers.get(eventName) ?? new Set<RealtimeEventHandler>()
      set.add(handler)
      handlers.set(eventName, set)
      return () => set.delete(handler)
    },
    onStateChange: () => () => {},
    start: () => Promise.resolve(),
    stop: () => Promise.resolve(),
  }
  return { ...actual, realtimeConnection: fake }
})

function push(eventName: string, payload: unknown): void {
  for (const handler of [...(handlers.get(eventName) ?? [])]) handler(payload)
}

const { createRealtimeFeed, realtimeFeed } = await import('./realtimeFeed')
const { removedPosts } = await import('./removedPosts')

beforeEach(() => {
  removedPosts.resetForTests()
})

afterEach(() => {
  realtimeFeed.stop()
})

describe('realtimeFeed singleton - PostRemoved is recorded in removedPosts', () => {
  it('records the id of a valid PostRemoved on the shared connection, once', async () => {
    await realtimeFeed.start()
    const changed = vi.fn()
    removedPosts.subscribe(changed)

    push('PostRemoved', { postId: 'post-taken-down' })

    expect([...removedPosts.getAll()]).toEqual(['post-taken-down'])
    expect(changed).toHaveBeenCalledTimes(1)
  })

  it('records nothing for a malformed payload', () => {
    push('PostRemoved', { postId: '' })
    push('PostRemoved', { id: 'post-taken-down' })
    push('PostRemoved', 'post-taken-down')
    push('PostRemoved', null)

    expect(removedPosts.getAll().size).toBe(0)
  })

  it('records it with the feed not started yet, and after it has stopped (#462)', async () => {
    push('PostRemoved', { postId: 'before-start' })
    await realtimeFeed.start()
    realtimeFeed.stop()
    push('PostRemoved', { postId: 'after-stop' })

    expect([...removedPosts.getAll()]).toEqual(['before-start', 'after-stop'])
  })

  it('an isolated createRealtimeFeed() writes to no global state', async () => {
    const connection: RealtimeConnection = {
      state: HubConnectionState.Disconnected,
      subscribe(eventName, handler) {
        const set = handlers.get(`isolated:${eventName}`) ?? new Set<RealtimeEventHandler>()
        set.add(handler)
        handlers.set(`isolated:${eventName}`, set)
        return () => set.delete(handler)
      },
      onStateChange: () => () => {},
      start: () => Promise.resolve(),
      stop: () => Promise.resolve(),
    }
    const isolated = createRealtimeFeed({ connection })
    isolated.subscribeRemoved(() => {})
    await isolated.start()

    push('isolated:PostRemoved', { postId: 'post-isolated' })

    expect(removedPosts.has('post-isolated')).toBe(false)
    isolated.stop()
  })
})
