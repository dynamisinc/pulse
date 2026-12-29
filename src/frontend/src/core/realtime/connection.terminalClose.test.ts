/**
 * core/realtime/connection.terminalClose.test.ts
 * ---------------------------------------------------------------------------
 * #856: the shared hub connection after a TERMINAL close that is not a sign-out (auto-reconnect
 * exhausted, e.g. repeated 403s when the principal changed), against the REAL wrapper over fake
 * hub connections (`@/test/fakeHubConnection`), on fake timers:
 *  - a terminal close rebuilds ONCE with the current token and recovers;
 *  - the rebuild budget is refilled only after STABLE_CONNECTION_MS of staying connected (and a
 *    reconnecting episode cancels that timer), so a hub that accepts and then drops us cannot
 *    loop: at most one immediate rebuild per window, then paced tries;
 *  - no rebuild when signed out or after a deliberate stop();
 *  - a listener that synchronously restarts on the close owns the restart (one new connection);
 *  - a late frame from the abandoned connection reaches nobody;
 *  - a failed rebuild announces the loss only if its connection is still the current one;
 *  - the pre-existing stop() semantics this relies on (a consumer restarting on 'stopped' builds
 *    one connection; a stop during a start in flight leaves no overtaken connection live).
 *
 * An exercise switch is NOT handled here: the console reloads the page instead.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  HubConnectionState,
  resetConnectionForSession,
  STABLE_CONNECTION_MS,
  SWITCHING,
} from './connection'
import type { RealtimeStateReason } from './connection'
import { clearTokens, setTokens } from '@/core/auth/tokenStore'
import { createFakeTransport } from '@/test/fakeHubConnection'
import type { FakeTransport } from '@/test/fakeHubConnection'

const flush = () => vi.advanceTimersByTimeAsync(0)

interface Seen {
  readonly state: HubConnectionState
  readonly reason: RealtimeStateReason | undefined
}

function observe(transport: FakeTransport): Seen[] {
  const seen: Seen[] = []
  transport.connection.onStateChange((state, reason) => seen.push({ state, reason }))
  return seen
}

const reasonlessLoss = (seen: Seen[]) =>
  seen.filter(s => s.state === HubConnectionState.Disconnected && s.reason === undefined).length

beforeEach(() => {
  vi.useFakeTimers()
  setTokens({ token: 'token-exercise-A' })
})
afterEach(() => {
  vi.useRealTimers()
  clearTokens()
})

describe('stop() semantics the rebuild relies on', () => {
  it('a consumer that restarts on "stopped" builds exactly one connection', async () => {
    const transport = createFakeTransport()
    transport.connection.subscribe('X', () => {})
    await transport.connection.start()
    transport.connection.onStateChange((_state, reason) => {
      if (reason === 'stopped') void transport.connection.start().catch(() => {})
    })

    void transport.connection.stop() // a sign-in's reset
    await flush()

    expect(transport.fakes).toHaveLength(2)
    expect(transport.connection.state).toBe(HubConnectionState.Connected)
  })

  it('a stop during a start in flight leaves no overtaken connection live', async () => {
    let hold: { release: () => void } | undefined
    const transport = createFakeTransport((fake, index) => {
      if (index === 0) {
        fake.completesDespiteStop = true // a transport that finishes its handshake anyway
        hold = fake.holdStart()
      }
    })
    transport.connection.subscribe('X', () => {})
    const inFlight = transport.connection.start()
    inFlight.catch(() => {})

    void transport.connection.stop()
    hold?.release()
    await flush()
    await flush()
    expect(transport.fakes[0]?.state).toBe(HubConnectionState.Disconnected)

    await transport.connection.start()
    expect(transport.fakes).toHaveLength(2)
    expect(transport.fakes[0]?.state).toBe(HubConnectionState.Disconnected)
    expect(transport.latest().state).toBe(HubConnectionState.Connected)
  })
})

describe('terminal close that is not a sign-out', () => {
  it('rebuilds once with the current token and recovers', async () => {
    const transport = createFakeTransport()
    transport.connection.subscribe('X', () => {})
    await transport.connection.start()
    setTokens({ token: 'token-exercise-B' })

    transport.latest().triggerClose()
    await flush()

    expect(transport.fakes).toHaveLength(2)
    expect(transport.latest().startedWithToken).toBe('token-exercise-B')
    expect(transport.connection.state).toBe(HubConnectionState.Connected)
  })

  it('reads as lost from the drop until it is back or deliberately stopped, never before', async () => {
    let refuse = false
    const transport = createFakeTransport(fake => {
      if (refuse) fake.startImpl = () => Promise.reject(new Error('503'))
    })
    expect(transport.connection.lost).toBe(false)
    await transport.connection.start()
    expect(transport.connection.lost).toBe(false)

    transport.latest().triggerClose() // rebuilt at once
    await flush()
    expect(transport.connection.lost).toBe(false)

    refuse = true
    transport.latest().triggerClose()
    await flush()
    expect(transport.connection.lost).toBe(true)

    void transport.connection.stop()
    await flush()
    expect(transport.connection.lost).toBe(false)
  })

  it('a hub that keeps refusing gets one immediate rebuild, then paced tries (no storm)', async () => {
    const transport = createFakeTransport((fake, index) => {
      if (index >= 1) fake.startImpl = () => Promise.reject(new Error('403'))
    })
    const seen = observe(transport)
    transport.connection.subscribe('X', () => {})
    await transport.connection.start()

    transport.latest().triggerClose()
    await flush()
    await vi.advanceTimersByTimeAsync(STABLE_CONNECTION_MS * 3)

    expect(transport.fakes).toHaveLength(2)
    // 90 s of tries, 4 to 6 s apart (see connection.longOutage.test.ts).
    expect(transport.latest().startCallCount).toBeGreaterThanOrEqual(15)
    expect(transport.latest().startCallCount).toBeLessThanOrEqual(23)
    // The close itself, then the refused rebuild: two reasonless losses, however many tries.
    expect(reasonlessLoss(seen)).toBe(2)
    expect(transport.connection.state).toBe(HubConnectionState.Disconnected)
  })

  it('a rebuilt connection that connects and then drops again and again: one rebuild per window, no loop', async () => {
    const transport = createFakeTransport()
    transport.connection.subscribe('X', () => {})
    await transport.connection.start()

    transport.latest().triggerClose() // rebuild #1 (budget spent)
    await flush()
    expect(transport.fakes).toHaveLength(2)

    for (let i = 0; i < 6; i += 1) {
      await transport.connection.start() // a consumer's recovery driver reconnects it ...
      expect(transport.connection.state).toBe(HubConnectionState.Connected)
      await vi.advanceTimersByTimeAsync(STABLE_CONNECTION_MS - 1000) // ... never stable long enough
      transport.latest().triggerClose() // ... and it drops again
      await flush()
    }
    expect(transport.fakes).toHaveLength(2) // no further rebuild
    expect(transport.connection.state).toBe(HubConnectionState.Disconnected)
  })

  it('refills the budget after the connection stayed up for STABLE_CONNECTION_MS', async () => {
    const transport = createFakeTransport()
    transport.connection.subscribe('X', () => {})
    await transport.connection.start()
    transport.latest().triggerClose()
    await flush()
    expect(transport.fakes).toHaveLength(2)

    await vi.advanceTimersByTimeAsync(STABLE_CONNECTION_MS)
    transport.latest().triggerClose()
    await flush()
    expect(transport.fakes).toHaveLength(3)
  })

  it('does not rebuild when signed out, nor a connection a deliberate stop() abandoned', async () => {
    const signedOut = createFakeTransport()
    signedOut.connection.subscribe('X', () => {})
    await signedOut.connection.start()
    clearTokens()
    signedOut.latest().triggerClose()
    await flush()
    expect(signedOut.fakes).toHaveLength(1)

    setTokens({ token: 'token-exercise-A' })
    const stopped = createFakeTransport()
    stopped.connection.subscribe('X', () => {})
    await stopped.connection.start()
    await stopped.connection.stop()
    await flush()
    expect(stopped.fakes).toHaveLength(1)
  })

  it('a listener that restarts synchronously on the close owns the restart: one new connection', async () => {
    const transport = createFakeTransport()
    transport.connection.subscribe('X', () => {})
    await transport.connection.start()
    transport.connection.onStateChange(state => {
      if (state !== HubConnectionState.Disconnected) return
      void transport.connection.start().catch(() => {})
    })

    transport.latest().triggerClose()
    await flush()

    expect(transport.fakes).toHaveLength(2)
    expect(transport.fakes[0]?.startCallCount).toBe(1) // the dead connection was not revived
    expect(transport.latest().startCallCount).toBe(1)
  })

  it('a late frame from the dead connection after the rebuild reaches nobody', async () => {
    const transport = createFakeTransport()
    const received: unknown[] = []
    transport.connection.subscribe('PostReceived', p => received.push(p))
    await transport.connection.start()
    const dead = transport.latest()

    dead.triggerClose()
    await flush()
    dead.emit('PostReceived', 'late-from-dead')
    transport.latest().emit('PostReceived', 'from-rebuilt')

    expect(received).toEqual(['from-rebuilt'])
  })

  it('a failed rebuild that a stop() overtook does not announce a reasonless loss', async () => {
    let hold: { fail: () => void } | undefined
    const transport = createFakeTransport((fake, index) => {
      if (index === 1) hold = fake.holdStart()
    })
    transport.connection.subscribe('X', () => {})
    await transport.connection.start()
    const seen = observe(transport)

    transport.latest().triggerClose() // rebuild started, held
    await flush()
    expect(reasonlessLoss(seen)).toBe(1) // the close itself
    void transport.connection.stop() // a stop overtakes the rebuild
    await transport.connection.start() // and a consumer starts its own connection
    hold?.fail() // now the overtaken rebuild's start fails
    await flush()

    expect(reasonlessLoss(seen)).toBe(1)
    expect(transport.latest().state).toBe(HubConnectionState.Connected)
  })
})

describe('stop() after a terminal close', () => {
  it('buries a dead connection left after a spent rebuild, and still announces stopped', async () => {
    const transport = createFakeTransport()
    transport.connection.subscribe('X', () => {})
    await transport.connection.start()
    transport.latest().triggerClose() // rebuild #1 spends the budget
    await flush()
    transport.latest().triggerClose() // the rebuilt connection drops too: left dead in place
    await flush()
    expect(transport.fakes).toHaveLength(2)
    expect(transport.connection.state).toBe(HubConnectionState.Disconnected)
    const seen = observe(transport)

    await transport.connection.stop() // a sign-out
    await flush()

    expect(seen).toEqual([{ state: HubConnectionState.Disconnected, reason: 'stopped' }])
    await transport.connection.start() // the next identity builds a NEW connection
    expect(transport.fakes).toHaveLength(3)
  })

  it('a stop() that never had anything to bury stays silent', async () => {
    const transport = createFakeTransport()
    transport.connection.subscribe('X', () => {}) // built, never started
    const seen = observe(transport)

    await transport.connection.stop()
    await flush()

    expect(seen).toEqual([])
  })

  it('resets the rebuild budget: a new identity after a sign-out gets its own rebuild', async () => {
    const transport = createFakeTransport()
    transport.connection.subscribe('X', () => {})
    await transport.connection.start()
    transport.latest().triggerClose() // budget spent
    await flush()
    expect(transport.fakes).toHaveLength(2)

    await transport.connection.stop() // sign-out
    setTokens({ token: 'token-next-identity' }) // sign-in
    await transport.connection.start()
    expect(transport.fakes).toHaveLength(3)
    transport.latest().triggerClose() // within the old stable window
    await flush()

    expect(transport.fakes).toHaveLength(4) // the new identity's own rebuild
  })

  it('a listener that stops the connection while the close is announced prevents the rebuild', async () => {
    const transport = createFakeTransport()
    transport.connection.subscribe('X', () => {})
    await transport.connection.start()
    transport.connection.onStateChange((state, reason) => {
      if (state === HubConnectionState.Disconnected && reason === undefined) {
        void transport.connection.stop()
      }
    })

    transport.latest().triggerClose()
    await flush()

    expect(transport.fakes).toHaveLength(1) // nothing rebuilt behind the stop's back
  })

  it('a listener that signs the session out while the close is announced prevents the rebuild', async () => {
    const transport = createFakeTransport()
    transport.connection.subscribe('X', () => {})
    await transport.connection.start()
    transport.connection.onStateChange((state, reason) => {
      if (state === HubConnectionState.Disconnected && reason === undefined) clearTokens()
    })

    transport.latest().triggerClose()
    await flush()

    expect(transport.fakes).toHaveLength(1)
  })
})

describe('beginExerciseSwitch() (#856)', () => {
  it('stops the hub and makes start() reject quietly until endExerciseSwitch()', async () => {
    const transport = createFakeTransport()
    transport.connection.subscribe('X', () => {})
    await transport.connection.start()

    void transport.connection.beginExerciseSwitch()
    await flush()
    await expect(transport.connection.start()).rejects.toThrow(SWITCHING)
    await expect(transport.connection.start()).rejects.toThrow(SWITCHING)
    expect(transport.fakes).toHaveLength(1) // nothing was built
    expect(transport.connection.state).toBe(HubConnectionState.Disconnected)

    transport.connection.endExerciseSwitch()
    await transport.connection.start()
    expect(transport.fakes).toHaveLength(2)
    expect(transport.connection.state).toBe(HubConnectionState.Connected)
  })

  it('endExerciseSwitch() announces a deliberate stop once and restarts the hub itself', async () => {
    const transport = createFakeTransport()
    transport.connection.subscribe('X', () => {})
    await transport.connection.start()
    void transport.connection.beginExerciseSwitch()
    await flush()
    const seen = observe(transport)

    transport.connection.endExerciseSwitch()
    transport.connection.endExerciseSwitch()
    await flush()

    // One deliberate-stop announcement (the second call is silent), then the connection's own
    // restart (something is subscribed and a token exists) connects.
    expect(seen).toEqual([
      { state: HubConnectionState.Disconnected, reason: 'stopped' },
      { state: HubConnectionState.Connected, reason: undefined },
    ])
    expect(transport.fakes).toHaveLength(2)
  })

  it('the session reset lifts the guard before stopping, so a sign-out then sign-in starts the hub', async () => {
    const transport = createFakeTransport()
    transport.connection.subscribe('X', () => {})
    await transport.connection.start()
    void transport.connection.beginExerciseSwitch()
    await flush()
    await expect(transport.connection.start()).rejects.toThrow(SWITCHING)

    resetConnectionForSession(transport.connection) // sign-out in the middle of the switch
    setTokens({ token: 'token-next-identity' }) // sign-in
    await flush()
    await transport.connection.start() // the next identity's consumer

    expect(transport.fakes).toHaveLength(2)
    expect(transport.latest().startedWithToken).toBe('token-next-identity')
    expect(transport.connection.state).toBe(HubConnectionState.Connected)
  })
})

describe('endExerciseSwitch() with a consumer that starts during the announcement', () => {
  it('builds exactly one connection', async () => {
    const transport = createFakeTransport()
    transport.connection.subscribe('X', () => {})
    await transport.connection.start()
    transport.connection.onStateChange((_state, reason) => {
      // A re-attaching consumer (the feed, a channel stream) starts on the deliberate stop.
      if (reason === 'stopped') void transport.connection.start().catch(() => {})
    })
    void transport.connection.beginExerciseSwitch()
    await flush()
    expect(transport.fakes).toHaveLength(1)

    transport.connection.endExerciseSwitch() // the announcement AND the connection's own start
    await flush()

    expect(transport.fakes).toHaveLength(2) // shared memoised start: one connection, not two
    expect(transport.connection.state).toBe(HubConnectionState.Connected)
  })
})

describe('the stable timer', () => {
  it('a reconnecting episode cancels the stable timer, so it cannot refill the budget meanwhile', async () => {
    const transport = createFakeTransport()
    transport.connection.subscribe('X', () => {})
    await transport.connection.start()
    transport.latest().triggerClose() // rebuild #1: budget spent, stable timer armed
    await flush()
    expect(transport.fakes).toHaveLength(2)

    await vi.advanceTimersByTimeAsync(10_000)
    transport.latest().triggerReconnecting() // SignalR is reconnecting: not stable any more
    await vi.advanceTimersByTimeAsync(STABLE_CONNECTION_MS * 2)
    transport.latest().triggerClose() // the reconnect gave up

    await flush()
    expect(transport.fakes).toHaveLength(2) // the budget was never refilled: no second rebuild
  })
})
