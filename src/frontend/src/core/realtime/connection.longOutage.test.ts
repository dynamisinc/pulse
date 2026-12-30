/**
 * core/realtime/connection.longOutage.test.ts
 * ---------------------------------------------------------------------------
 * A network that is gone for MINUTES, longer than SignalR's own reconnecting lasts, against the
 * REAL wrapper over fake hub connections and fake timers. Nobody but the connection itself brings
 * it back here: only the social feed and the kiosk ever restarted it, so on every other page a
 * long drop left the alert bar frozen until a reload.
 *
 * Pins: it keeps trying while a session is signed in; it tries at once when the network or the tab
 * comes back; it never tries after `stop()`, a sign-out, or with nobody listening; it never has two
 * attempts, or two connections, at once; and the tries themselves are not announced.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HubConnectionState } from './connection'
import type { RealtimeStateReason } from './connection'
import { clearTokens, SESSION_MARKER_KEY, setTokens } from '@/core/auth/tokenStore'
import { createFakeTransport } from '@/test/fakeHubConnection'
import type { FakeTransport } from '@/test/fakeHubConnection'

const MINUTE = 60_000
/** The longest wait between two tries: about 5 seconds, plus the random part. */
const ONE_TRY_MS = 6_000

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

/** A transport whose hub is reachable only while `network.up`. */
function world() {
  const network = { up: true }
  const transport = createFakeTransport(fake => {
    fake.startImpl = () =>
      network.up ? Promise.resolve() : Promise.reject(new TypeError('Failed to fetch'))
  })
  return { network, transport }
}

const attempts = ({ fakes }: FakeTransport) => fakes.reduce((sum, f) => sum + f.startCallCount, 0)
const liveCount = ({ fakes }: FakeTransport) =>
  fakes.filter(f => f.state !== HubConnectionState.Disconnected).length

/** Connected with one subscriber, then the network goes and SignalR gives up after a minute. */
async function cutOff() {
  const { network, transport } = world()
  const received: unknown[] = []
  const unsubscribe = transport.connection.subscribe('X', payload => received.push(payload))
  await transport.connection.start()
  network.up = false
  transport.latest().triggerReconnecting()
  await pass(MINUTE)
  transport.latest().triggerClose()
  await pass(0)
  return { network, transport, received, unsubscribe }
}

function setVisibility(state: DocumentVisibilityState): void {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state)
  document.dispatchEvent(new Event('visibilitychange'))
}

beforeEach(() => {
  vi.useFakeTimers()
  setTokens({ token: 'token-exercise-A' })
})
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
  clearTokens()
})

describe('an outage of several minutes', () => {
  it('keeps trying until the network is back, then delivers to the same subscriber', async () => {
    const { network, transport, received } = await cutOff()

    await pass(10 * MINUTE)
    expect(transport.connection.state).toBe(HubConnectionState.Disconnected)
    expect(transport.connection.lost).toBe(true)

    network.up = true
    await pass(ONE_TRY_MS)

    expect(transport.connection.state).toBe(HubConnectionState.Connected)
    expect(transport.connection.lost).toBe(false)
    transport.latest().emit('X', 'after the outage')
    expect(received).toEqual(['after the outage'])
    expect(liveCount(transport)).toBe(1)
  })

  it('tries about every 5 seconds, never in a storm', async () => {
    const { transport } = await cutOff()
    const before = attempts(transport)

    await pass(5 * MINUTE)

    const tried = attempts(transport) - before
    expect(tried).toBeGreaterThanOrEqual(300 / 6 - 1)
    expect(tried).toBeLessThanOrEqual(300 / 4)
  })

  it('stops trying once connected', async () => {
    const { network, transport } = await cutOff()
    network.up = true
    await pass(ONE_TRY_MS)
    const before = attempts(transport)

    await pass(5 * MINUTE)
    window.dispatchEvent(new Event('online'))
    await pass(MINUTE)

    expect(attempts(transport)).toBe(before)
  })

  it('announces nothing while it tries, then one return', async () => {
    const { transport, network } = world()
    transport.connection.subscribe('X', () => {})
    await transport.connection.start()
    const seen: [HubConnectionState, RealtimeStateReason | undefined][] = []
    network.up = false
    transport.latest().triggerClose()
    await pass(0)
    transport.connection.onStateChange((state, reason) => seen.push([state, reason]))

    await pass(5 * MINUTE)
    expect(seen).toEqual([])
    network.up = true
    await pass(ONE_TRY_MS)

    expect(seen).toEqual([[HubConnectionState.Connected, undefined]])
  })

  it('presents the token that is current when it tries, not the one it lost', async () => {
    const { network, transport } = await cutOff()
    setTokens({ token: 'token-renewed' })
    network.up = true
    await pass(ONE_TRY_MS)
    expect(transport.latest().startedWithToken).toBe('token-renewed')
  })

  it('also recovers a page that was opened while the hub was unreachable', async () => {
    const { network, transport } = world()
    network.up = false
    transport.connection.subscribe('X', () => {})
    await expect(transport.connection.start()).rejects.toThrow()

    await pass(3 * MINUTE)
    network.up = true
    await pass(ONE_TRY_MS)

    expect(transport.connection.state).toBe(HubConnectionState.Connected)
  })

  it('recovers from a second outage right after the first (the one rebuild is spent)', async () => {
    const { network, transport } = await cutOff()
    network.up = true
    await pass(ONE_TRY_MS)
    network.up = false
    transport.latest().triggerClose()
    await pass(2 * MINUTE)
    expect(transport.connection.state).toBe(HubConnectionState.Disconnected)

    network.up = true
    await pass(ONE_TRY_MS)

    expect(transport.connection.state).toBe(HubConnectionState.Connected)
    expect(liveCount(transport)).toBe(1)
  })
})

describe('the network or the tab coming back', () => {
  it('tries at once on "online"', async () => {
    const { network, transport } = await cutOff()
    network.up = true
    window.dispatchEvent(new Event('online'))
    await pass(0)
    expect(transport.connection.state).toBe(HubConnectionState.Connected)
  })

  it('tries at once when the tab becomes visible, not when it is hidden', async () => {
    const { network, transport } = await cutOff()
    network.up = true
    setVisibility('hidden')
    await pass(0)
    expect(transport.connection.state).toBe(HubConnectionState.Disconnected)
    setVisibility('visible')
    await pass(0)
    expect(transport.connection.state).toBe(HubConnectionState.Connected)
  })

  it('makes one attempt when both events and two consumers ask at the same time', async () => {
    const { network, transport } = await cutOff()
    network.up = true
    const hold = transport.latest().holdStart()
    const before = attempts(transport)

    window.dispatchEvent(new Event('online'))
    setVisibility('visible')
    const consumers = [transport.connection.start(), transport.connection.start()]
    window.dispatchEvent(new Event('online'))
    await pass(MINUTE) // a slow attempt is not doubled by the timer either
    expect(attempts(transport) - before).toBe(1)

    hold.release()
    await Promise.all(consumers)
    await pass(MINUTE)
    expect(attempts(transport) - before).toBe(1)
    expect(liveCount(transport)).toBe(1)
  })
})

describe('when it must not try', () => {
  const poke = async () => {
    window.dispatchEvent(new Event('online'))
    setVisibility('visible')
    await pass(5 * MINUTE)
  }

  it('after stop(), which is still announced so that consumers re-attach', async () => {
    const { network, transport } = await cutOff()
    const reasons: (RealtimeStateReason | undefined)[] = []
    transport.connection.onStateChange((_state, reason) => reasons.push(reason))
    network.up = true

    await transport.connection.stop()
    const before = attempts(transport)
    await poke()

    expect(attempts(transport)).toBe(before)
    expect(liveCount(transport)).toBe(0)
    expect(reasons).toEqual(['stopped'])
  })

  it('after stop() on a connection that never came up', async () => {
    const { network, transport } = world()
    network.up = false
    const reasons: (RealtimeStateReason | undefined)[] = []
    transport.connection.onStateChange((_state, reason) => reasons.push(reason))
    transport.connection.subscribe('X', () => {})
    await transport.connection.start().catch(() => {})
    network.up = true

    await transport.connection.stop()
    const before = attempts(transport)
    await poke()

    expect(attempts(transport)).toBe(before)
    expect(reasons).toEqual(['stopped']) // it was being retried, so ending it is news
  })

  it('after a stop() that overtakes an attempt in flight', async () => {
    const { network, transport } = await cutOff()
    network.up = true
    const hold = transport.latest().holdStart()
    window.dispatchEvent(new Event('online'))
    const before = attempts(transport)

    const stopped = transport.connection.stop()
    hold.fail()
    await stopped
    await poke()

    expect(attempts(transport)).toBe(before)
    expect(liveCount(transport)).toBe(0)
  })

  it('after a sign-out that only cleared the token', async () => {
    const { network, transport } = await cutOff()
    network.up = true
    clearTokens()
    const before = attempts(transport)
    await poke()
    expect(attempts(transport)).toBe(before)
  })

  it('once another tab has signed in as someone else (the token is theirs)', async () => {
    const { network, transport } = await cutOff()
    network.up = true
    sessionStorage.setItem(SESSION_MARKER_KEY, 'another-sign-in')
    const before = attempts(transport)
    await poke()
    expect(attempts(transport)).toBe(before)
  })

  it('not even the one immediate rebuild, once another tab has signed in as someone else', async () => {
    const { transport } = world()
    transport.connection.subscribe('X', () => {})
    await transport.connection.start()
    sessionStorage.setItem(SESSION_MARKER_KEY, 'another-sign-in')
    transport.latest().triggerClose()
    await pass(MINUTE)
    expect(attempts(transport)).toBe(1)
    expect(transport.connection.state).toBe(HubConnectionState.Disconnected)
  })

  it('once nobody is subscribed', async () => {
    const { network, transport, unsubscribe } = await cutOff()
    network.up = true
    unsubscribe()
    const before = attempts(transport)
    await poke()
    expect(attempts(transport)).toBe(before)
  })

  it('once only a passive subscriber is left', async () => {
    const { network, transport, unsubscribe } = await cutOff()
    transport.connection.subscribe('Y', () => {}, { passive: true })
    network.up = true
    unsubscribe()
    const before = attempts(transport)
    await poke()
    expect(attempts(transport)).toBe(before)
  })

  it('while an exercise switch is in flight; a refused switch starts it again', async () => {
    const { network, transport } = await cutOff()
    network.up = true
    void transport.connection.beginExerciseSwitch()
    const before = attempts(transport)
    await poke()
    expect(attempts(transport)).toBe(before)

    transport.connection.endExerciseSwitch()
    await pass(0)
    expect(transport.connection.state).toBe(HubConnectionState.Connected)
    expect(liveCount(transport)).toBe(1)
  })
})
