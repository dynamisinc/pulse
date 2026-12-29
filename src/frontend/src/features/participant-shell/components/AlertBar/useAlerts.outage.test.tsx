/**
 * features/participant-shell/components/AlertBar/useAlerts.outage.test.tsx
 * ---------------------------------------------------------------------------
 * The alert bar through a LONG outage, with nothing else mounted that would restart the shared
 * connection (a news, weather, press or portal page). The REAL connection wrapper runs over fake
 * hub connections (`@/test/fakeHubConnection`); `api` is a fake server the test switches off.
 *
 * Pins: the bar converges on the server's set once the network is back, also when the first read
 * after it fails; it is read on a timer while the hub alone is down, and the `/alerts` history
 * with it; and through the outage it keeps the last set it knew.
 */
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Alert } from './alertTypes'
import { clearTokens, setTokens } from '@/core/auth/tokenStore'
import type { ManagedRealtimeConnection } from '@/core/realtime/connection'
import { api } from '@/core/services/api'
import { createFakeTransport, type FakeTransport } from '@/test/fakeHubConnection'
import { makeQueryClient, makeWrapper, ok, wireAlert } from './liveAlertsTestUtils'
import { ALERTS_FALLBACK_READ_MS, useAlerts } from './useAlerts'
import { useAlertsHistory } from './useAlertsHistory'

const shared = vi.hoisted(() => ({ current: null as ManagedRealtimeConnection | null }))

vi.mock('@/core/config/mockData', () => ({ USE_MOCK_DATA: false }))
vi.mock('@/core/services/api', () => ({ api: { get: vi.fn() } }))
vi.mock('@/core/realtime/connection', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/realtime/connection')>()),
  get realtimeConnection() {
    return shared.current
  },
}))
vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({
    exerciseId: 'ex-outage-0001',
    exerciseName: 'Outage Test Exercise',
    timeZone: 'UTC',
    status: 'active',
  }),
}))

const MINUTE = 60_000
/** The longest wait for a fallback read, and React Query's own batched notification of it. */
const ONE_READ_MS = ALERTS_FALLBACK_READ_MS * 1.2 + 50
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

const server = { hubUp: true, apiUp: true, alerts: [] as Alert[] }
let transport: FakeTransport

const ids = (alerts: readonly Alert[]) => alerts.map(alert => alert.id)

/** The bar, live, showing `warning`. */
async function mountedWithWarning() {
  server.alerts = [wireAlert({ id: 'warning', severity: 'emergency' })]
  const view = renderHook(() => useAlerts(), { wrapper: makeWrapper(makeQueryClient()) })
  await pass(0)
  expect(ids(view.result.current)).toEqual(['warning'])
  return view
}

/** Everything goes, and SignalR gives up after its minute. */
async function cutOff() {
  server.hubUp = false
  server.apiUp = false
  act(() => transport.latest().triggerReconnecting())
  await pass(MINUTE)
  act(() => transport.latest().triggerClose())
}

beforeEach(() => {
  vi.useFakeTimers()
  setTokens({ token: 'token' })
  Object.assign(server, { hubUp: true, apiUp: true, alerts: [] })
  vi.mocked(api.get).mockImplementation(() => (server.apiUp
    ? Promise.resolve(ok({ alerts: server.alerts }))
    : Promise.reject(new Error('Network Error'))) as ReturnType<typeof api.get>)
  transport = createFakeTransport(fake => {
    fake.startImpl = () =>
      server.hubUp ? Promise.resolve() : Promise.reject(new Error('unreachable'))
  })
  shared.current = transport.connection
})
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  clearTokens()
})

describe('useAlerts: an outage of several minutes', () => {
  it('drops an alert cancelled, and shows one issued, while it was cut off', async () => {
    const { result } = await mountedWithWarning()
    await cutOff()
    server.alerts = [wireAlert({ id: 'issued-meanwhile', severity: 'advisory' })]
    await pass(5 * MINUTE)
    // Last known set: hiding a warning because the wifi dropped would be the worse mistake.
    expect(ids(result.current)).toEqual(['warning'])

    server.hubUp = true
    server.apiUp = true
    act(() => { window.dispatchEvent(new Event('online')) })
    await pass(0)

    expect(ids(result.current)).toEqual(['issued-meanwhile'])
  })

  it('does so without an "online" event (the wifi stayed, the internet went)', async () => {
    const { result } = await mountedWithWarning()
    await cutOff()
    server.alerts = []
    await pass(5 * MINUTE)
    server.hubUp = true
    server.apiUp = true
    await pass(6_000)
    expect(result.current).toEqual([])
  })

  it('reads again until it succeeds when the read after the reconnect fails', async () => {
    const { result } = await mountedWithWarning()
    await cutOff()
    server.alerts = []
    server.hubUp = true // back a moment before the API answers
    await pass(10_000)
    expect(ids(result.current)).toEqual(['warning'])

    server.apiUp = true
    await pass(ONE_READ_MS)

    expect(result.current).toEqual([])
  })

  it('goes quiet once it is live again: no reads on a timer', async () => {
    await mountedWithWarning()
    await cutOff()
    server.hubUp = true
    server.apiUp = true
    await pass(10_000)
    const reads = vi.mocked(api.get).mock.calls.length
    await pass(10 * MINUTE)
    expect(api.get).toHaveBeenCalledTimes(reads)
  })
})

describe('useAlerts: the /alerts page under the bar', () => {
  const barAndPage = () => renderHook(
    () => ({ bar: useAlerts(), page: useAlertsHistory() }),
    { wrapper: makeWrapper(makeQueryClient()) },
  )

  it('recovers with the bar when the reads after the reconnect fail', async () => {
    const { result } = barAndPage()
    await pass(0)
    await cutOff()
    server.alerts = [wireAlert({ id: 'raised-meanwhile', severity: 'emergency' })]
    server.hubUp = true // back a moment before the API answers
    await pass(10_000)
    expect(result.current.page.isError).toBe(true)

    server.apiUp = true
    await pass(ONE_READ_MS)
    expect(ids(result.current.bar)).toEqual(['raised-meanwhile'])
    expect(ids(result.current.page.alerts)).toEqual(['raised-meanwhile'])
  })

  it('recovers too when the set did not change', async () => {
    server.alerts = [wireAlert({ id: 'warning', severity: 'emergency' })]
    const { result } = barAndPage()
    await pass(0)
    await cutOff()
    server.hubUp = true
    await pass(10_000)
    expect(result.current.page.isError).toBe(true)

    server.apiUp = true
    await pass(ONE_READ_MS)
    expect(ids(result.current.page.alerts)).toEqual(['warning'])
  })

  it('is left alone when only the bar had failed: its good list is not put at risk', async () => {
    server.alerts = [wireAlert({ id: 'warning', severity: 'emergency' })]
    const { result } = barAndPage()
    await pass(0)
    server.hubUp = false
    act(() => transport.latest().triggerClose())
    server.apiUp = false
    await pass(ONE_READ_MS)
    const historyReads = () =>
      vi.mocked(api.get).mock.calls.filter(([url]) => url.includes('history')).length
    const before = historyReads()

    server.apiUp = true
    await pass(ONE_READ_MS)
    expect(historyReads()).toBe(before)
    expect(ids(result.current.page.alerts)).toEqual(['warning'])
  })

  it('is not left on the older answer of a first read the bar overtook', async () => {
    server.hubUp = false
    let answerFirst = (): void => {}
    let historyReads = 0
    vi.mocked(api.get).mockImplementation((url: string) => {
      const answer = ok({ alerts: server.alerts })
      const read = !url.includes('history') || historyReads++ > 0
        ? Promise.resolve(answer)
        : new Promise<typeof answer>(resolve => { answerFirst = () => resolve(answer) })
      return read as ReturnType<typeof api.get>
    })
    const { result } = barAndPage()
    await pass(0)
    server.alerts = [wireAlert({ id: 'raised-meanwhile', severity: 'emergency' })]
    await pass(ONE_READ_MS)
    expect(ids(result.current.bar)).toEqual(['raised-meanwhile'])

    answerFirst() // "none", from before the alert
    await pass(0)
    expect(ids(result.current.page.alerts)).toEqual(['raised-meanwhile'])
  })
})

describe('useAlerts: only the hub is down', () => {
  it('is not left reading on a timer by an old start that fails after a newer one connected', async () => {
    const holds: ReturnType<FakeTransport['fakes'][number]['holdStart']>[] = []
    transport = createFakeTransport((fake, index) => {
      if (index === 0) holds.push(fake.holdStart())
    })
    shared.current = transport.connection
    renderHook(() => useAlerts(), { wrapper: makeWrapper(makeQueryClient()) })
    void transport.connection.stop() // a sign-in: the bar starts the next connection
    await pass(0)
    expect(transport.connection.state).toBe('Connected')
    holds[0]?.fail()
    await pass(0)

    const reads = vi.mocked(api.get).mock.calls.length
    await pass(5 * MINUTE)
    expect(api.get).toHaveBeenCalledTimes(reads)
  })

  it('reads the set on a timer, so the bar cannot disagree with a site that still loads', async () => {
    const { result } = await mountedWithWarning()
    server.hubUp = false
    act(() => transport.latest().triggerClose())
    server.alerts = []
    await pass(ONE_READ_MS)
    expect(result.current).toEqual([])
  })

  it('the /alerts history follows the bar, so the two never contradict each other', async () => {
    const { result } = renderHook(
      () => ({ bar: useAlerts(), page: useAlertsHistory().alerts }),
      { wrapper: makeWrapper(makeQueryClient()) },
    )
    await pass(0)
    server.hubUp = false
    act(() => transport.latest().triggerClose())
    server.alerts = [wireAlert({ id: 'raised-meanwhile', severity: 'emergency' })]
    await pass(ONE_READ_MS)
    expect(ids(result.current.bar)).toEqual(['raised-meanwhile'])
    expect(ids(result.current.page)).toEqual(['raised-meanwhile'])
  })

  it('does so while the first connection attempt hangs', async () => {
    transport = createFakeTransport(fake => { fake.holdStart() })
    shared.current = transport.connection
    const { result } = await mountedWithWarning()
    server.alerts = []
    await pass(ONE_READ_MS)
    expect(result.current).toEqual([])
  })

  it('stops asking once the session is over', async () => {
    await mountedWithWarning()
    server.hubUp = false
    act(() => transport.latest().triggerClose())
    await pass(ONE_READ_MS)
    clearTokens() // a refused renewal
    await pass(ONE_READ_MS)
    const reads = vi.mocked(api.get).mock.calls.length
    await pass(5 * MINUTE)
    expect(api.get).toHaveBeenCalledTimes(reads)
  })

  it('does so on a page opened while it is down', async () => {
    server.hubUp = false
    const { result } = renderHook(() => useAlerts(), { wrapper: makeWrapper(makeQueryClient()) })
    await pass(0)
    server.alerts = [wireAlert({ id: 'new', severity: 'emergency' })]
    await pass(ONE_READ_MS)
    expect(ids(result.current)).toEqual(['new'])
  })

  it('shows an active alert whose first read failed, without waiting for a push', async () => {
    server.apiUp = false
    server.alerts = [wireAlert({ id: 'active', severity: 'emergency' })]
    const { result } = renderHook(() => useAlerts(), { wrapper: makeWrapper(makeQueryClient()) })
    await pass(1_000)
    expect(result.current).toEqual([])
    server.apiUp = true
    await pass(ONE_READ_MS)
    expect(ids(result.current)).toEqual(['active'])
  })
})
