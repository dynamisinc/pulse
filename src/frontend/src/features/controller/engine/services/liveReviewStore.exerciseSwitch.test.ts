/**
 * features/controller/engine/services/liveReviewStore.exerciseSwitch.test.ts
 * ---------------------------------------------------------------------------
 * #856: the live review-queue store across a REFUSED exercise switch (4xx). The store calls
 * `connection.start()` ONCE when it attaches and afterwards only listens for `Connected`; it has
 * no re-attach on a deliberate stop and no polling fallback. So when the switch guard
 * (`beginExerciseSwitch`) stops the hub and the switch is then refused, nothing in the store
 * would ever restart it. `endExerciseSwitch()` therefore starts the connection itself (when
 * something is subscribed and a token exists), and the store - mounted ALONE on the fake
 * transport, with no other consumer - gets its `Connected` and resyncs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HubConnectionState } from '@/core/realtime/connection'
import { clearTokens, setTokens } from '@/core/auth/tokenStore'
import { createFakeTransport } from '@/test/fakeHubConnection'
import type { FakeTransport } from '@/test/fakeHubConnection'
import { liveReviewStore } from './liveReviewStore'

const getMock = vi.fn()

vi.mock('@/core/services/api', () => ({
  api: {
    get: (...args: unknown[]) => getMock(...args),
    post: () => Promise.resolve({ data: {} }),
  },
}))

async function flush(): Promise<void> {
  for (let i = 0; i < 12; i += 1) await Promise.resolve()
}

let transport: FakeTransport

beforeEach(() => {
  getMock.mockReset()
  getMock.mockResolvedValue({ data: [] })
  liveReviewStore.resetForTests()
  setTokens({ token: 'staff-token' })
  transport = createFakeTransport()
})

afterEach(() => {
  liveReviewStore.resetForTests()
  clearTokens()
})

describe('liveReviewStore (the only consumer) across a refused exercise switch', () => {
  it('the hub is rebuilt after a 4xx and the store sees Connected and re-reads the queue', async () => {
    liveReviewStore.ensureStarted(transport.connection)
    await flush()
    expect(transport.fakes).toHaveLength(1)
    const readsBefore = getMock.mock.calls.length
    const connectedSeen = vi.fn()
    transport.connection.onStateChange(state => {
      if (state === HubConnectionState.Connected) connectedSeen()
    })

    void transport.connection.beginExerciseSwitch()
    await flush()
    expect(transport.connection.state).toBe(HubConnectionState.Disconnected)

    transport.connection.endExerciseSwitch() // all the hook does on a 4xx
    await flush()

    expect(transport.fakes).toHaveLength(2) // rebuilt, by the connection itself
    expect(transport.connection.state).toBe(HubConnectionState.Connected)
    expect(connectedSeen).toHaveBeenCalledTimes(1)
    expect(getMock.mock.calls.length).toBeGreaterThan(readsBefore) // resynced on Connected
  })

  it('does not start without a session token', async () => {
    liveReviewStore.ensureStarted(transport.connection)
    await flush()
    void transport.connection.beginExerciseSwitch()
    await flush()

    clearTokens()
    transport.connection.endExerciseSwitch()
    await flush()

    expect(transport.fakes).toHaveLength(1)
  })

  it('does not start when nothing is subscribed', async () => {
    void transport.connection.beginExerciseSwitch() // never subscribed, never started
    await flush()

    transport.connection.endExerciseSwitch()
    await flush()

    expect(transport.fakes).toHaveLength(0)
  })
})
