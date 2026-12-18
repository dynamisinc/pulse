/**
 * features/social/services/realtimeFeed.exerciseSwitch.test.ts
 * ---------------------------------------------------------------------------
 * #856, with a REAL consumer: a started `createRealtimeFeed` (live on the staff console through
 * `useLiveWorldFeed`) over the real shared-connection wrapper on a fake transport.
 *
 * The feed re-attaches whenever the connection is deliberately stopped (`reattach` on
 * `'stopped'`), which used to reopen the hub on the OLD principal while the switch request was
 * still in flight. `beginExerciseSwitch()` stops the hub and makes `start()` reject quietly
 * (`SWITCHING`): no connection is built however often the feed asks, and the feed is NOT in
 * `realtime` mode (it stays degraded, polling) because it knows it is not live. A REFUSED switch
 * (`endExerciseSwitch()`) announces a deliberate stop, so the feed re-attaches through its own
 * path: the hub restarts once and the feed is real-time again, or, if the hub is down, it falls
 * back to polling. Nothing restarts without a session token, and a sign-out followed by a
 * sign-in in the middle of a switch starts the hub for the new identity.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HubConnectionState, resetConnectionForSession } from '@/core/realtime/connection'
import { clearTokens, setTokens } from '@/core/auth/tokenStore'
import { createFakeTransport } from '@/test/fakeHubConnection'
import type { FakeTransport } from '@/test/fakeHubConnection'
import type { Post } from '@/features/social'
import { createRealtimeFeed } from './realtimeFeed'
import type { SessionResettableFeed } from './realtimeFeed'

const POLL_MS = 1000

let transport: FakeTransport
let feed: SessionResettableFeed
/** While true every connection's start() is refused (the hub is down). */
let hubDown = false

beforeEach(async () => {
  vi.useFakeTimers()
  hubDown = false
  setTokens({ token: 'staff-token' })
  transport = createFakeTransport(fake => {
    fake.startImpl = () => (hubDown ? Promise.reject(new Error('hub down')) : Promise.resolve())
  })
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
  it('does not reopen the hub and is not "realtime" while the guard is on', async () => {
    expect(transport.fakes).toHaveLength(1)
    expect(feed.mode).toBe('realtime')

    void transport.connection.beginExerciseSwitch()
    // The feed's re-attach and its poll loop keep asking for a connection for a long time.
    await vi.advanceTimersByTimeAsync(POLL_MS * 60)

    expect(transport.fakes).toHaveLength(1) // no new connection was built
    expect(transport.connection.state).toBe(HubConnectionState.Disconnected)
    expect(feed.mode).not.toBe('realtime') // it does not believe it is live
  })

  it('after a refused switch (4xx) the hub restarts once and the feed is real-time again', async () => {
    void transport.connection.beginExerciseSwitch()
    await vi.advanceTimersByTimeAsync(POLL_MS * 5)
    expect(transport.fakes).toHaveLength(1)

    transport.connection.endExerciseSwitch() // all the hook does on a 4xx
    await vi.advanceTimersByTimeAsync(POLL_MS * 5)

    expect(transport.fakes).toHaveLength(2) // the feed re-attached once
    expect(transport.connection.state).toBe(HubConnectionState.Connected)
    expect(feed.mode).toBe('realtime')
  })

  it('after a refused switch with the hub down, the feed ends up polling (not stranded)', async () => {
    void transport.connection.beginExerciseSwitch()
    await vi.advanceTimersByTimeAsync(POLL_MS * 5)

    hubDown = true
    transport.connection.endExerciseSwitch()
    await vi.advanceTimersByTimeAsync(POLL_MS * 5)

    expect(feed.mode).toBe('polling')
    expect(transport.connection.state).toBe(HubConnectionState.Disconnected)
  })

  it('nothing restarts without a session token (a sign-out ends the switch)', async () => {
    void transport.connection.beginExerciseSwitch()
    await vi.advanceTimersByTimeAsync(POLL_MS * 2)

    clearTokens() // signed out
    resetConnectionForSession(transport.connection)
    // Only the deliberate-stop announcement is flushed (no poll tick yet): the feed's re-attach
    // saw no token and did not start. (A later poll tick may still try; with no token that
    // negotiate is refused by the server, as before.)
    await vi.advanceTimersByTimeAsync(0)

    expect(transport.fakes).toHaveLength(1)
  })

  it('a sign-out then sign-in in the middle of a switch starts the hub for the new identity', async () => {
    void transport.connection.beginExerciseSwitch()
    await vi.advanceTimersByTimeAsync(POLL_MS * 2)

    clearTokens()
    resetConnectionForSession(transport.connection)
    setTokens({ token: 'next-identity-token' })
    await vi.advanceTimersByTimeAsync(POLL_MS * 5)

    expect(transport.fakes).toHaveLength(2)
    expect(transport.latest().startedWithToken).toBe('next-identity-token')
    expect(feed.mode).toBe('realtime')
  })
})
