/**
 * The Weather Desk hooks after a STREAM GAP under a mounted, confirmed page (Critical: a retracted
 * warning is never shown, and the site never disagrees with the alert bar). A warning retracted
 * during the gap sends no frame to this client, so it is still cached; if the resync read FAILS
 * the cache must be withheld until a read begun after the reconnect succeeds. A read that succeeds
 * keeps the site on screen throughout (NFR-002). See RECHECK in `readConfirmation.ts`.
 *
 * Root StrictMode as in `main.tsx` (effects run twice); every render logged; the fake server
 * answers with the state it had WHEN THE READ WAS MADE.
 */

import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AxiosResponse } from 'axios'
import { HubConnectionState } from '@/core/realtime/connection'
import { api } from '@/core/services/api'
import { FakeConnection, makeWrapper, manualFrames } from '@/features/channels/data/dataTestUtils'
import type { FrameScheduler } from '@/features/channels/data/useChannelStream'
import {
  WEATHER_SITE_FIXTURE,
  WEATHER_SUMMARY_FIXTURE,
  WEATHER_SITE_WARNING_PRODUCT,
  type WeatherSiteDto,
} from '../contract'
import { RECHECK_DEADLINE_MS } from '@/features/channels/data/readConfirmation'
import { RECHECK_RETRY_DELAYS_MS } from '@/features/channels/data/useRecheckRecovery'
import { useWeatherProductStatus } from './useWeatherProductStatus'
import { useWeatherSummary } from './useWeatherSummary'
import { useWeatherSiteLive, type UseWeatherSiteLiveResult } from './useWeatherSiteLive'
import { resetZoneMemory } from './weatherZoneMemory'

vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'America/Chicago' }),
  useOptionalExerciseContext: () => undefined,
}))

/**
 * `waitFor` that also works on the fake clock, which only moves when told: real time never leaks
 * into it, so a loaded machine cannot fire a timer early.
 */
async function until(assertion: () => void, options?: { timeout: number }): Promise<void> {
  if (!vi.isFakeTimers()) return waitFor(assertion, options)
  for (let step = 0; step < 20; step += 1) {
    try {
      return assertion()
    } catch {
      await act(async () => { await vi.advanceTimersByTimeAsync(5) })
    }
  }
  assertion()
}

beforeEach(() => resetZoneMemory())
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

const NORTH = 'kestrel-county-north'
const CANDIDATES = [NORTH]
const HEADLINE = WEATHER_SITE_WARNING_PRODUCT.summary.headline
/** The server after the warning was retracted. */
const RETRACTED: WeatherSiteDto = {
  ...WEATHER_SITE_FIXTURE,
  products: WEATHER_SITE_FIXTURE.products.filter(p => p.summary.headline !== HEADLINE),
}
/** Longer than the scheduler's 2 s window, for a read that waits for it to close. */
const PAST_WINDOW = { timeout: 4000 }

interface Stream {
  readonly connection: FakeConnection
  readonly scheduleFrame: FrameScheduler
}

interface Outcome {
  readonly status: string
  readonly site: WeatherSiteDto | undefined
}

async function gap<T extends Outcome>(useHook: (stream: Stream) => T) {
  const connection = new FakeConnection()
  const { scheduleFrame } = manualFrames()
  const stream = { connection, scheduleFrame }
  const made = makeWrapper()
  const server = { hold: false, body: WEATHER_SITE_FIXTURE }
  const held: { resolve: () => void; reject: () => void; signal: AbortSignal | undefined }[] = []
  vi.spyOn(api, 'get').mockImplementation((_url, config) => {
    const answer = { data: structuredClone(server.body), status: 200 } as AxiosResponse
    if (!server.hold) return Promise.resolve(answer)
    return new Promise<AxiosResponse>((resolve, reject) => {
      held.push({
        resolve: () => resolve(answer),
        reject: () => reject(new Error('down')),
        signal: config?.signal as AbortSignal | undefined,
      })
    })
  })
  const log: T[] = []
  const hook = renderHook(() => {
    const result = useHook(stream)
    log.push(result)
    return result
  }, { wrapper: made.Wrapper, reactStrictMode: true })
  await until(() => expect(hook.result.current.status).toBe('ready'))
  server.hold = true
  server.body = RETRACTED // the frame for this is lost in the gap
  return {
    hook,
    log,
    held,
    now: () => hook.result.current,
    reconnect: () => act(() => {
      connection.setState(HubConnectionState.Reconnecting)
      connection.setState(HubConnectionState.Connected)
    }),
    wait: (count: number) => until(() => expect(held.length).toBe(count), PAST_WINDOW),
    settle: (index: number) => act(async () => { held[index]?.resolve() }),
    fail: (index: number) => act(async () => { held[index]?.reject() }),
  }
}

const shown = (renders: readonly Outcome[]) => JSON.stringify(renders.map(r => r.site))

const HOOKS = [
  {
    name: 'useWeatherSiteLive',
    useHook: (stream: Stream) => useWeatherSiteLive(NORTH, { stream }),
    failedStatus: 'error',
  },
  {
    name: 'useWeatherProductStatus',
    useHook: (stream: Stream) => useWeatherProductStatus(CANDIDATES, { stream }),
    failedStatus: 'unavailable',
  },
]

describe.each(HOOKS)('$name after a stream gap', ({ useHook, failedStatus }) => {
  async function failedResync() {
    const w = await gap<Outcome>(useHook)
    await w.reconnect()
    await w.wait(1)
    await w.fail(0)
    await until(() => expect(w.now().status).toBe(failedStatus))
    return w
  }

  it('a failed resync read withholds the retracted warning', async () => {
    const w = await failedResync()
    expect(w.now().site).toBeUndefined()
  })

  it('a successful resync keeps the site throughout and drops the warning (NFR-002)', async () => {
    const w = await gap<Outcome>(useHook)
    expect(shown([w.now()])).toContain(HEADLINE)
    const mark = w.log.length
    await w.reconnect()
    await w.wait(1)
    expect(shown([w.now()])).toContain(HEADLINE)
    await w.settle(0)
    await until(() => expect(shown([w.now()])).not.toContain(HEADLINE))
    expect(w.log.slice(mark).every(r => r.status === 'ready' && r.site !== undefined)).toBe(true)
  })

  it('a second reconnect stays withheld until a read succeeds', async () => {
    const w = await failedResync()
    const mark = w.log.length
    await w.reconnect()
    expect(w.now().status).toBe(failedStatus)
    await w.wait(2)
    expect(w.now().status).toBe(failedStatus) // a background read never flaps to loading
    await w.settle(1)
    await until(() => expect(w.now().status).toBe('ready'))
    expect(shown(w.log.slice(mark))).not.toContain(HEADLINE)
  }, 10_000)
})

describe('useWeatherSiteLive: retry() after a failed resync', () => {
  it('is loading while the reader\'s retry runs, then shows the site without the warning', async () => {
    const w = await gap<UseWeatherSiteLiveResult>(stream => useWeatherSiteLive(NORTH, { stream }))
    await w.reconnect()
    await w.wait(1)
    await w.fail(0)
    await until(() => expect(w.now().status).toBe('error'))
    act(() => w.now().retry())
    await w.wait(2)
    expect(w.now().status).toBe('loading')
    await w.settle(1)
    await until(() => expect(w.now().status).toBe('ready'))
    expect(shown([w.now()])).not.toContain(HEADLINE)
  })
})

describe('useWeatherSiteLive: a hung resync read', () => {
  it('is error at the deadline; retry() aborts it and recovers', async () => {
    const w = await gap<UseWeatherSiteLiveResult>(stream => useWeatherSiteLive(NORTH, { stream }))
    vi.useFakeTimers()
    await w.reconnect()
    await w.wait(1)
    await pass(RECHECK_DEADLINE_MS + 100)
    expect(w.now().status).toBe('error')
    expect(w.now().site).toBeUndefined()
    act(() => w.now().retry())
    await w.wait(2)
    expect(w.held[0]?.signal?.aborted).toBe(true)
    await w.settle(1)
    await until(() => expect(w.now().status).toBe('ready'))
    expect(shown([w.now()])).not.toContain(HEADLINE)
  })
})

describe('useWeatherProductStatus: automatic recovery', () => {
  const useStatus = (stream: Stream) => useWeatherProductStatus(CANDIDATES, { stream })

  it('retries with a growing wait that stops growing, and recovers', async () => {
    const w = await gap(useStatus)
    vi.useFakeTimers()
    await w.reconnect()
    await w.wait(1)
    await w.fail(0)
    const delays = [...RECHECK_RETRY_DELAYS_MS, RECHECK_RETRY_DELAYS_MS[3]]
    for (const [index, delay] of delays.entries()) {
      await pass(delay - 500)
      expect(w.held).toHaveLength(index + 1) // no tight loop
      await pass(600)
      await w.wait(index + 2)
      expect(w.now().status).toBe('unavailable')
      if (index < delays.length - 1) await w.fail(index + 1)
    }
    await w.settle(delays.length)
    await until(() => expect(w.now().status).toBe('ready'))
    expect(shown([w.now()])).not.toContain(HEADLINE)
  }, 20_000)

  it('replaces a hung read from the deadline on, never a fresh one, until one answers', async () => {
    const w = await gap(useStatus)
    vi.useFakeTimers()
    await w.reconnect()
    await w.wait(1)
    await pass(RECHECK_DEADLINE_MS + 100)
    expect(w.held).toHaveLength(1) // the backoff starts at the deadline
    await pass(RECHECK_RETRY_DELAYS_MS[0])
    await w.wait(2)
    expect(w.held[0]?.signal?.aborted).toBe(true)
    // The replacement is fresh: the next ticks join it.
    await pass(RECHECK_RETRY_DELAYS_MS[1] + RECHECK_RETRY_DELAYS_MS[2] - 6000)
    expect(w.held).toHaveLength(2)
    expect(w.held[1]?.signal?.aborted).toBe(false)
    // It hangs too: once it is as old as the deadline, a later tick replaces it.
    await pass(RECHECK_RETRY_DELAYS_MS[3] + 6000)
    await w.wait(3)
    expect(w.held[1]?.signal?.aborted).toBe(true)
    expect(w.now().status).toBe('unavailable')
    await w.settle(2)
    await until(() => expect(w.now().status).toBe('ready'))
    expect(shown([w.now()])).not.toContain(HEADLINE)
  }, 20_000)

  it('a deadline after a failure does not make the fresh backoff read look hung', async () => {
    const w = await gap(useStatus)
    vi.useFakeTimers()
    await w.reconnect()
    await w.wait(1)
    await pass(RECHECK_DEADLINE_MS - 5000)
    await w.fail(0) // withheld by the failure, well before the deadline
    await pass(RECHECK_RETRY_DELAYS_MS[0] + 100)
    await w.wait(2) // a held retry, started about 3 s before the deadline fires
    await pass(3000) // the deadline fires
    await pass(RECHECK_RETRY_DELAYS_MS[1] - 2400) // past the next tick: the read is about 5 s old
    expect(w.held).toHaveLength(2)
    expect(w.held[1]?.signal?.aborted).toBe(false)
  }, 20_000)

  it('a tab that becomes visible retries at once, not at the next tick', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get')
    const w = await gap(useStatus)
    await w.reconnect()
    await w.wait(1)
    visibility.mockReturnValue('hidden')
    await w.fail(0)
    await until(() => expect(w.now().status).toBe('unavailable'))
    visibility.mockReturnValue('visible')
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    // Well inside the first 2 s backoff.
    expect(w.held).toHaveLength(2)
  })

  it('a hidden tab starts no automatic retry; a visible one does', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get')
    const w = await gap(useStatus)
    vi.useFakeTimers()
    await w.reconnect()
    await w.wait(1)
    await w.fail(0)
    visibility.mockReturnValue('hidden')
    await pass(RECHECK_RETRY_DELAYS_MS[0] + RECHECK_RETRY_DELAYS_MS[1] + 500)
    expect(w.held).toHaveLength(1)
    visibility.mockReturnValue('visible')
    await pass(RECHECK_RETRY_DELAYS_MS[2])
    await w.wait(2)
  }, 20_000)

  it('a hung resync read is unavailable at the deadline, never loading', async () => {
    const w = await gap(useStatus)
    vi.useFakeTimers()
    const mark = w.log.length
    await w.reconnect()
    await pass(RECHECK_DEADLINE_MS + 100)
    expect(w.now().status).toBe('unavailable')
    expect(w.now().site).toBeUndefined()
    expect(w.log.slice(mark).every(r => r.status !== 'loading')).toBe(true)
  })
})

describe('useWeatherProductStatus: nothing to ask, then asked again', () => {
  it('is loading until the new read settles, not "unavailable" first', async () => {
    let hang = false
    let release: () => void = () => undefined
    const answer = { data: structuredClone(WEATHER_SITE_FIXTURE), status: 200 } as AxiosResponse
    vi.spyOn(api, 'get').mockImplementation(() => {
      if (!hang) return Promise.resolve(answer)
      return new Promise(resolve => { release = () => resolve(answer) })
    })
    const made = makeWrapper()
    const connection = new FakeConnection()
    const log: string[] = []
    const hook = renderHook((candidates: readonly string[] | undefined) => {
      const result = useWeatherProductStatus(candidates, { stream: { connection } })
      log.push(result.status)
      return result
    }, {
      wrapper: made.Wrapper,
      reactStrictMode: true,
      initialProps: CANDIDATES as readonly string[] | undefined,
    })
    await until(() => expect(hook.result.current.status).toBe('ready'))
    hook.rerender(undefined) // the article is withheld: there are no zones to ask about
    expect(hook.result.current.status).toBe('unavailable')
    hang = true
    const mark = log.length
    hook.rerender(CANDIDATES)
    expect(log.slice(mark).every(status => status === 'loading')).toBe(true)
    await act(async () => { release() })
    await until(() => expect(hook.result.current.status).toBe('ready'))
  })
})

describe('useWeatherProductStatus: once settled, never loading again', () => {
  it('a re-read after a failed FIRST read stays unavailable', async () => {
    let hang = false
    vi.spyOn(api, 'get').mockImplementation(() => {
      return hang ? new Promise(() => undefined) : Promise.reject(new Error('down'))
    })
    const made = makeWrapper()
    const connection = new FakeConnection()
    const hook = renderHook(
      () => useWeatherProductStatus(CANDIDATES, { stream: { connection } }),
      { wrapper: made.Wrapper, reactStrictMode: true },
    )
    await until(() => expect(hook.result.current.status).toBe('unavailable'))
    hang = true
    act(() => { void made.client.invalidateQueries() })
    await until(() => expect(made.client.isFetching()).toBe(1))
    expect(hook.result.current.status).toBe('unavailable')
  })
})

describe('useWeatherSummary: a hung resync read', () => {
  it('is withheld as error at the deadline, the hung read is replaced, and it recovers', async () => {
    let hold = false
    const held: { resolve: () => void; signal: AbortSignal | undefined }[] = []
    const answer = { data: structuredClone(WEATHER_SUMMARY_FIXTURE), status: 200 } as AxiosResponse
    vi.spyOn(api, 'get').mockImplementation((_url, config) => {
      if (!hold) return Promise.resolve(answer)
      return new Promise<AxiosResponse>(resolve => {
        held.push({ resolve: () => resolve(answer), signal: config?.signal as AbortSignal })
      })
    })
    const made = makeWrapper()
    const connection = new FakeConnection()
    const hook = renderHook(
      () => useWeatherSummary(undefined, { stream: { connection } }),
      { wrapper: made.Wrapper, reactStrictMode: true },
    )
    await until(() => expect(hook.result.current.status).toBe('ready'))
    hold = true
    vi.useFakeTimers()
    await act(async () => {
      connection.setState(HubConnectionState.Reconnecting)
      connection.setState(HubConnectionState.Connected)
    })
    await pass(RECHECK_DEADLINE_MS - 1000)
    expect(hook.result.current.status).toBe('ready')
    await pass(1100)
    expect(hook.result.current.status).toBe('error')
    expect(hook.result.current.summary).toBeUndefined()
    const hung = held.length
    await pass(RECHECK_RETRY_DELAYS_MS[0])
    expect(held).toHaveLength(hung + 1)
    expect(held[hung - 1]?.signal?.aborted).toBe(true)
    await act(async () => { held[hung]?.resolve() })
    await until(() => expect(hook.result.current.status).toBe('ready'))
    expect(hook.result.current.summary?.top?.headline).toBe(WEATHER_SUMMARY_FIXTURE.top?.headline)
  })
})
