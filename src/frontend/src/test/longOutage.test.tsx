/**
 * test/longOutage.test.tsx
 * ---------------------------------------------------------------------------
 * What a page shows after the network was gone for MINUTES: the consumers of the shared live
 * connection together, over the REAL wrapper and fake hub connections. The alert bar has its own
 * suite (`AlertBar/useAlerts.outage.test.tsx`), the connection too
 * (`core/realtime/connection.longOutage.test.ts`).
 *
 * Pins: news, press and weather pages resync with nothing else mounted, and a story retracted
 * meanwhile goes; the feed hears one recovery; and the feed's and the kiosk's own restarts join the
 * connection's instead of competing with it.
 */
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AxiosResponse } from 'axios'
import { clearTokens, setTokens } from '@/core/auth/tokenStore'
import { HubConnectionState } from '@/core/realtime/connection'
import type { ManagedRealtimeConnection } from '@/core/realtime/connection'
import { api } from '@/core/services/api'
import { useChannelStream, useContentList } from '@/features/channels/data'
import { makeWrapper, summary } from '@/features/channels/data/dataTestUtils'
import { KIOSK_HEARTBEAT_MS, useKioskKeepAlive } from '@/features/portal/kiosk/frame/useKioskKeepAlive'
import { createRealtimeFeed } from '@/features/social/services/realtimeFeed'
import { createFakeTransport, type FakeTransport } from './fakeHubConnection'

const shared = vi.hoisted(() => ({
  current: null as ManagedRealtimeConnection | null,
  online: true,
}))

vi.mock('@/core/config/mockData', () => ({ USE_MOCK_DATA: false }))
vi.mock('@/core/realtime/connection', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/realtime/connection')>()
  return {
    ...actual,
    get realtimeConnection() {
      return shared.current ?? actual.realtimeConnection
    },
  }
})
vi.mock('@/core/auth', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/auth')>()),
  resolveSession: () => (shared.online
    ? Promise.resolve({})
    : Promise.reject(new Error('Network Error'))),
}))
vi.mock('@/core/exerciseContext', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/exerciseContext')>()),
  useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'America/Chicago' }),
}))

const MINUTE = 60_000
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

let transport: FakeTransport
let connection: ManagedRealtimeConnection

const attempts = () => transport.fakes.reduce((sum, fake) => sum + fake.startCallCount, 0)
const liveCount = () =>
  transport.fakes.filter(fake => fake.state !== HubConnectionState.Disconnected).length

/** The network goes for `minutes`; SignalR gives up after the first of them. */
async function outage(minutes: number) {
  shared.online = false
  act(() => transport.latest().triggerReconnecting())
  await pass(MINUTE)
  act(() => transport.latest().triggerClose())
  await pass((minutes - 1) * MINUTE)
}

async function networkBack() {
  shared.online = true
  act(() => { window.dispatchEvent(new Event('online')) })
  await pass(100)
}

beforeEach(() => {
  vi.useFakeTimers()
  setTokens({ token: 'token' })
  shared.online = true
  transport = createFakeTransport(fake => {
    fake.startImpl = () =>
      shared.online ? Promise.resolve() : Promise.reject(new Error('unreachable'))
  })
  connection = transport.connection
  shared.current = connection
})
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
  clearTokens()
})

describe('channel pages', () => {
  it.each(['news', 'press', 'weather'] as const)('%s resyncs once', async channelId => {
    const onResync = vi.fn()
    renderHook(() => useChannelStream({ channelId, connection, onResync }))
    await pass(0)
    onResync.mockClear() // the first connect after mount is a resync too

    await outage(6)
    expect(onResync).not.toHaveBeenCalled()
    await networkBack()
    await pass(5 * MINUTE)

    expect(onResync).toHaveBeenCalledTimes(1)
  })

  it('a story retracted during the outage is gone after it', async () => {
    const kept = summary({ headline: 'Kept' })
    const retracted = summary({ headline: 'Retracted meanwhile' })
    let items = [retracted, kept]
    vi.spyOn(api, 'get').mockImplementation(() => (shared.online
      ? Promise.resolve({ data: { items, nextCursor: null } } as AxiosResponse)
      : Promise.reject(new Error('Network Error'))))
    const { result } = renderHook(
      () => useContentList({ channelId: 'news' }, { stream: { connection } }),
      { wrapper: makeWrapper().Wrapper },
    )
    await pass(5_000)
    expect(result.current.items.map(item => item.headline)).toEqual(['Retracted meanwhile', 'Kept'])

    items = [kept]
    await outage(6)
    await networkBack()
    await pass(5_000)

    expect(result.current.status).toBe('ready')
    expect(result.current.items.map(item => item.headline)).toEqual(['Kept'])
  })
})

describe('consumers with a restart of their own', () => {
  it('the feed hears one recovery and stops polling, on one connection', async () => {
    const fetchFeed = vi.fn(() => (shared.online
      ? Promise.resolve([])
      : Promise.reject(new Error('Network Error'))))
    const feed = createRealtimeFeed({ connection, fetchFeed })
    const onRecovered = vi.fn()
    feed.subscribeRecovered?.(onRecovered)
    void feed.start()
    await pass(0)

    await outage(6)
    expect(feed.mode).toBe('polling')
    await networkBack()

    expect(onRecovered).toHaveBeenCalledTimes(1)
    expect(feed.mode).toBe('realtime')
    expect(liveCount()).toBe(1)
    const reads = fetchFeed.mock.calls.length
    await pass(5 * MINUTE)
    expect(fetchFeed).toHaveBeenCalledTimes(reads)
    feed.stop()
  })

  it('the kiosk\'s restart joins the attempt that is running', async () => {
    connection.subscribe('AlertsChanged', () => {})
    await connection.start()
    renderHook(() => useKioskKeepAlive())
    await outage(6)

    // The next attempt is slow: the kiosk's `online` restart and its heartbeats meet it halfway.
    const hold = transport.latest().holdStart()
    const before = attempts()
    await networkBack()
    await pass(3 * KIOSK_HEARTBEAT_MS)
    expect(attempts() - before).toBe(1)

    hold.release()
    await pass(3 * KIOSK_HEARTBEAT_MS)
    expect(attempts() - before).toBe(1)
    expect(connection.state).toBe(HubConnectionState.Connected)
    expect(liveCount()).toBe(1)
  })
})
