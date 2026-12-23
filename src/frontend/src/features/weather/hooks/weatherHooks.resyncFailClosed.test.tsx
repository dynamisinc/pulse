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
  WEATHER_SITE_WARNING_PRODUCT,
  type WeatherSiteDto,
} from '../contract'
import { useWeatherProductStatus } from './useWeatherProductStatus'
import { useWeatherSiteLive } from './useWeatherSiteLive'
import { resetZoneMemory } from './weatherZoneMemory'

vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'America/Chicago' }),
  useOptionalExerciseContext: () => undefined,
}))

beforeEach(() => resetZoneMemory())
afterEach(() => vi.restoreAllMocks())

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
  const held: { resolve: () => void; reject: () => void }[] = []
  vi.spyOn(api, 'get').mockImplementation(() => {
    const answer = { data: structuredClone(server.body), status: 200 } as AxiosResponse
    if (!server.hold) return Promise.resolve(answer)
    return new Promise<AxiosResponse>((resolve, reject) => {
      held.push({ resolve: () => resolve(answer), reject: () => reject(new Error('down')) })
    })
  })
  const log: T[] = []
  const hook = renderHook(() => {
    const result = useHook(stream)
    log.push(result)
    return result
  }, { wrapper: made.Wrapper, reactStrictMode: true })
  await waitFor(() => expect(hook.result.current.status).toBe('ready'))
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
    wait: (count: number) => waitFor(() => expect(held.length).toBe(count), PAST_WINDOW),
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
    await waitFor(() => expect(w.now().status).toBe(failedStatus))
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
    await waitFor(() => expect(shown([w.now()])).not.toContain(HEADLINE))
    expect(w.log.slice(mark).every(r => r.status === 'ready' && r.site !== undefined)).toBe(true)
  })

  it('a second reconnect stays withheld until a read succeeds', async () => {
    const w = await failedResync()
    const mark = w.log.length
    await w.reconnect()
    expect(w.now().status).toBe(failedStatus)
    await w.wait(2)
    await waitFor(() => expect(w.now().status).toBe('loading'))
    await w.settle(1)
    await waitFor(() => expect(w.now().status).toBe('ready'))
    expect(shown(w.log.slice(mark))).not.toContain(HEADLINE)
  }, 10_000)
})
