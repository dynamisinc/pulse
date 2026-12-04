/**
 * features/social/services/realtimeFeed.exerciseSwitch.test.ts
 * ---------------------------------------------------------------------------
 * #856, with a REAL consumer: a started `createRealtimeFeed` (live on the staff console through
 * `useLiveWorldFeed`) over the real shared-connection wrapper on a fake transport.
 *
 * The feed re-attaches whenever the connection is deliberately stopped (`reattach` on
 * `'stopped'`), which used to reopen the hub on the OLD principal while the switch request was
 * still in flight. `beginExerciseSwitch()` stops the hub and makes `start()` a quiet no-op, so
 * no connection is built however often the feed (or its poll loop) asks; after a REFUSED switch
 * `endExerciseSwitch()` + `start()` restarts the hub exactly once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HubConnectionState } from '@/core/realtime/connection'
import { clearTokens, setTokens } from '@/core/auth/tokenStore'
import { createFakeTransport } from '@/test/fakeHubConnection'
import type { FakeTransport } from '@/test/fakeHubConnection'
import type { Post } from '@/features/social'
import { createRealtimeFeed } from './realtimeFeed'
import type { SessionResettableFeed } from './realtimeFeed'

const POLL_MS = 1000

let transport: FakeTransport
let feed: SessionResettableFeed

beforeEach(async () => {
  vi.useFakeTimers()
  setTokens({ token: 'staff-token' })
  transport = createFakeTransport()
  feed = createRealtimeFeed({
    connection: transport.connection,
    fetchFeed: vi.fn<() => Promise<Post[]>>().mockResolvedValue([]),
    pollIntervalMs: POLL_MS,
    reconnectWindowMs: 5000,
  })
  await feed.start()
  await vi.advanceTimersByTimeAsync(0)
})

afterEach(() => {
  feed.stop()
  vi.useRealTimers()
  clearTokens()
})

describe('a started feed while an exercise switch request is in flight', () => {
  it('does not reopen the hub on the old principal, however long the POST takes', async () => {
    expect(transport.fakes).toHaveLength(1)

    void transport.connection.beginExerciseSwitch()
    await vi.advanceTimersByTimeAsync(POLL_MS * 60) // the feed's re-attach and any poll loop

    expect(transport.fakes).toHaveLength(1) // no new connection was built
    expect(transport.connection.state).toBe(HubConnectionState.Disconnected)
  })

  it('after a refused switch (4xx) the hub restarts exactly once and the feed is real-time again', async () => {
    void transport.connection.beginExerciseSwitch()
    await vi.advanceTimersByTimeAsync(POLL_MS * 5)
    expect(transport.fakes).toHaveLength(1)

    transport.connection.endExerciseSwitch() // what useSetActiveExercise does on a 4xx ...
    await transport.connection.start() // ... followed by a start
    await vi.advanceTimersByTimeAsync(POLL_MS * 5)

    expect(transport.fakes).toHaveLength(2) // restarted once, not once per consumer
    expect(transport.connection.state).toBe(HubConnectionState.Connected)
    expect(feed.mode).toBe('realtime')
  })
})
