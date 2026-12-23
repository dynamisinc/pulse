/**
 * `useContentList` / `useContentItem` after a STREAM GAP under a mounted, confirmed hook
 * (Critical: retracted content is never shown). A story retracted during the gap sends no frame to
 * this client, so it is still cached; if the resync read FAILS the cache must be withheld until a
 * read begun after the reconnect succeeds. A read that succeeds keeps the rows on screen
 * throughout (NFR-002). See RECHECK in `readConfirmation.ts`.
 *
 * Root StrictMode (effects run twice); every render logged; the fake server answers with the state
 * it had WHEN THE READ WAS MADE and ignores the abort signal.
 */

import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { AxiosResponse } from 'axios'
import { useExerciseContext } from '@/core/exerciseContext'
import { HubConnectionState } from '@/core/realtime/connection'
import { api } from '@/core/services/api'
import type { ChannelContentSummaryDto } from '../contract'
import { MOCK_PUBLISHED_ARTICLE } from '../mocks'
import { FakeConnection, makeWrapper, manualFrames, retractedFrame, summary } from './dataTestUtils'
import { toTombstone } from './streamMerge'
import type { FrameScheduler } from './useChannelStream'
import { RECHECK_DEADLINE_MS } from './readConfirmation'
import { useContentItem, type UseContentItemResult } from './useContentItem'
import { RECHECK_RETRY_DELAYS_MS } from './useRecheckRecovery'
import { useContentList, type UseContentListResult } from './useContentList'

vi.mock('@/core/exerciseContext', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/exerciseContext')>()
  return { ...actual, useExerciseContext: vi.fn() }
})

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

beforeEach(() => {
  ;(useExerciseContext as Mock).mockReturnValue({ exerciseId: 'ex-1', timeZone: 'America/Chicago' })
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** Longer than the scheduler's 2 s window, for a read that waits for it to close. */
const PAST_WINDOW = { timeout: 4000 }

/** Fake timers that still let `waitFor` run; `pass` moves the clock. */
const fakeClock = () => vi.useFakeTimers()
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

interface Stream {
  readonly connection: FakeConnection
  readonly scheduleFrame: FrameScheduler
}

/** A mounted hook over a server whose answer (`body`) is fixed when each read is made. */
function world<T, A = undefined>(
  initial: unknown,
  useHook: (stream: Stream, arg: A) => T,
  initialArg?: A,
) {
  const connection = new FakeConnection()
  const frames = manualFrames()
  const made = makeWrapper()
  const server = { hold: false, body: initial }
  const held: { resolve: () => void; reject: () => void; signal: AbortSignal | undefined }[] = []
  vi.spyOn(api, 'get').mockImplementation((_url, config) => {
    const data = server.body
    if (!server.hold) return Promise.resolve({ data } as AxiosResponse)
    return new Promise<AxiosResponse>((resolve, reject) => {
      held.push({
        resolve: () => resolve({ data } as AxiosResponse),
        reject: () => reject(new Error('down')),
        signal: config?.signal as AbortSignal | undefined,
      })
    })
  })
  const log: T[] = []
  const stream = { connection, scheduleFrame: frames.scheduleFrame }
  const hook = renderHook((arg: A) => {
    const result = useHook(stream, arg)
    log.push(result)
    return result
  }, { wrapper: made.Wrapper, reactStrictMode: true, initialProps: initialArg as A })
  return {
    hook,
    log,
    client: made.client,
    server,
    held,
    now: () => hook.result.current,
    /** The hub drops and comes back: frames in between are never delivered. */
    reconnect: () => act(() => {
      connection.setState(HubConnectionState.Reconnecting)
      connection.setState(HubConnectionState.Connected)
    }),
    emit: (name: string, payload: unknown) => act(() => {
      connection.emit(name, payload)
      frames.tick()
    }),
    wait: (count: number) => until(() => expect(held.length).toBe(count), PAST_WINDOW),
    settle: (index: number) => act(async () => { held[index]?.resolve() }),
    fail: (index: number) => act(async () => { held[index]?.reject() }),
  }
}

describe('useContentList after a stream gap', () => {
  const row = (label: string) => summary({ headline: `Headline ${label}` })
  const page = (...items: ChannelContentSummaryDto[]) => ({ items, nextCursor: null })
  const headlines = (r: UseContentListResult) => r.items.map(i => i.headline)

  /** Confirmed [A, B]; then A is retracted during a gap (the server now holds [B]). */
  async function gap(before?: (w: ReturnType<typeof world<UseContentListResult>>) => void) {
    const a = row('A')
    const b = row('B')
    const w = world(page(a, b), stream =>
      useContentList({ channelId: 'news', outletSlug: 'newsline-7' }, { stream }))
    await until(() => expect(w.now().status).toBe('ready'))
    w.server.hold = true
    before?.(w)
    w.server.body = page(b)
    return { w, a, b }
  }

  function expectWithheld(r: UseContentListResult, status: 'loading' | 'error') {
    expect(r.items).toEqual([])
    expect(r.status).toBe(status)
    expect(r.hasNextPage).toBe(false)
  }

  async function failedResync() {
    const world_ = await gap()
    await world_.w.reconnect()
    await world_.w.wait(1)
    await world_.w.fail(0)
    await until(() => expect(world_.w.now().status).toBe('error'))
    return world_
  }

  it('(a) a failed resync read withholds the rows and shows error', async () => {
    const { w } = await failedResync()
    expectWithheld(w.now(), 'error')
  })

  it('(b) a retry in flight stays withheld, as loading', async () => {
    const { w } = await failedResync()
    const mark = w.log.length
    act(() => { void w.now().refetch() })
    await w.wait(2)
    await until(() => expect(w.now().status).toBe('loading'))
    expectWithheld(w.now(), 'loading')
    expect(w.log.slice(mark).every(r => r.items.length === 0)).toBe(true)
  })

  it('(c) a successful retry brings the rows back without the retracted story', async () => {
    const { w } = await failedResync()
    const mark = w.log.length
    act(() => { void w.now().refetch() })
    await w.wait(2)
    await w.settle(1)
    await until(() => expect(w.now().status).toBe('ready'))
    expect(headlines(w.now())).toEqual(['Headline B'])
    expect(JSON.stringify(w.log.slice(mark).map(r => r.items))).not.toContain('Headline A')
  })

  it('(d) a successful resync keeps the rows on screen throughout (NFR-002)', async () => {
    const { w } = await gap()
    const mark = w.log.length
    await w.reconnect()
    await w.wait(1)
    expect(headlines(w.now())).toEqual(['Headline A', 'Headline B'])
    await w.settle(0)
    await until(() => expect(headlines(w.now())).toEqual(['Headline B']))
    expect(w.log.slice(mark).every(r => r.status === 'ready' && r.items.length > 0)).toBe(true)
  })

  it('(e) a read already in flight at reconnect does not satisfy the recheck', async () => {
    // A read begun before the retraction, still running when the hub comes back.
    const { w } = await gap(x => act(() => { void x.now().refetch() }))
    await w.wait(1)
    await w.reconnect()
    await w.settle(0)
    await w.wait(2)
    expect(w.now().status).toBe('ready')
    await w.fail(1)
    await until(() => expect(w.now().status).toBe('error'))
    expectWithheld(w.now(), 'error')
  })

  it('a second reconnect while withheld does not bring the stale rows back', async () => {
    const { w } = await failedResync()
    const mark = w.log.length
    await w.reconnect()
    expectWithheld(w.now(), 'error')
    await w.wait(2)
    expectWithheld(w.now(), 'error') // the new read is not the reader's: no flap to loading
    await w.settle(1)
    await until(() => expect(w.now().status).toBe('ready'))
    expect(headlines(w.now())).toEqual(['Headline B'])
    expect(JSON.stringify(w.log.slice(mark).map(r => r.items))).not.toContain('Headline A')
  }, 10_000)

  it('a frame merged after the failure keeps the error state (and so the retry)', async () => {
    const { w } = await failedResync()
    await w.emit('ContentPublished', row('NEW'))
    // The merge writes the cache, which clears the query's own error flag.
    await until(() => expect(w.now().error).toBeNull())
    expectWithheld(w.now(), 'error')
  })

  it('a verified recheck is spent: a later failed background refetch keeps the rows', async () => {
    const { w } = await gap()
    await w.reconnect()
    await w.wait(1)
    await w.settle(0)
    await until(() => expect(headlines(w.now())).toEqual(['Headline B']))
    act(() => { void w.now().refetch() })
    await w.wait(2)
    await w.fail(1)
    await until(() => expect(w.now().error).not.toBeNull())
    expect(w.now().status).toBe('ready')
    expect(headlines(w.now())).toEqual(['Headline B'])
  })

  it('reconnect, R1, reconnect, R1 succeeds (rows stay), R2 fails: withheld', async () => {
    const { w } = await gap()
    await w.reconnect()
    await w.wait(1)
    await w.reconnect()
    await w.settle(0)
    expect(w.now().status).toBe('ready')
    await w.wait(2)
    await w.fail(1)
    await until(() => expect(w.now().status).toBe('error'))
    expectWithheld(w.now(), 'error')
  }, 10_000)

  it('a frame-triggered read after the failure does not flap back to loading', async () => {
    const { w } = await failedResync()
    const mark = w.log.length
    await w.emit('ContentPublished', row('NEW'))
    await w.emit('ContentRevised', { ...row('X'), updatedScenarioTime: '2026-12-02T15:00:00Z' })
    act(() => { void w.client.invalidateQueries() })
    await w.wait(2)
    expect(w.now().isFetching).toBe(true)
    expect(w.log.slice(mark).every(r => r.status === 'error')).toBe(true)
  })

  it('a hung resync read is withheld, as error, at the deadline; success brings rows back', async () => {
    const { w } = await gap()
    fakeClock()
    await w.reconnect()
    await w.wait(1)
    await pass(RECHECK_DEADLINE_MS - 1000)
    expect(headlines(w.now())).toEqual(['Headline A', 'Headline B'])
    await pass(1100)
    expectWithheld(w.now(), 'error')
    await w.settle(0)
    await until(() => expect(w.now().status).toBe('ready'))
    expect(headlines(w.now())).toEqual(['Headline B'])
  })

  it('further reconnects neither restart the deadline nor lift it', async () => {
    const { w } = await gap()
    fakeClock()
    await w.reconnect()
    await pass(RECHECK_DEADLINE_MS - 5000)
    await w.reconnect()
    await pass(5100)
    expectWithheld(w.now(), 'error')
    await w.reconnect()
    expectWithheld(w.now(), 'error')
  })

  it('a reader retry that hangs gives the error state back at the deadline', async () => {
    const { w } = await failedResync()
    fakeClock()
    act(() => { void w.now().refetch() })
    await w.wait(2)
    expectWithheld(w.now(), 'loading')
    await pass(RECHECK_DEADLINE_MS + 100)
    expectWithheld(w.now(), 'error')
  })

  it('a cancelled read while withheld is read again, not left loading with nothing running', async () => {
    const { w } = await gap()
    fakeClock()
    await w.reconnect()
    await w.wait(1)
    await pass(RECHECK_DEADLINE_MS + 100)
    await act(async () => { await w.client.cancelQueries() })
    await w.wait(2)
    await w.settle(1)
    await until(() => expect(headlines(w.now())).toEqual(['Headline B']))
  })

  it('a read begun before a retraction cannot bring the row back across a reconnect', async () => {
    const { w, a } = await gap(x => act(() => { void x.now().refetch() }))
    // The held read was made with [A, B]; the retraction is heard, then the hub drops.
    w.server.body = page(row('C'))
    await w.wait(1)
    await w.emit('ContentRetracted', retractedFrame(a))
    await w.reconnect()
    const mark = w.log.length
    await w.settle(0)
    await w.wait(2)
    expect(JSON.stringify(w.log.slice(mark).map(r => r.items))).not.toContain('Headline A')
    await w.settle(1)
    await until(() => expect(headlines(w.now())).toEqual(['Headline C']))
  }, 10_000)

  it('a row restored during the gap shows once the verifying read lands', async () => {
    const { w, a, b } = await gap()
    w.server.body = page(a, b)
    await w.emit('ContentRetracted', retractedFrame(a))
    await w.reconnect()
    await w.wait(1)
    expect(headlines(w.now())).toEqual(['Headline B'])
    await w.settle(0)
    await until(() => expect(headlines(w.now())).toEqual(['Headline A', 'Headline B']))
  }, 10_000)
})

describe.each([
  [
    'useContentList',
    { items: [summary({ headline: 'Headline A' })], nextCursor: null },
    (stream: Stream) => useContentList({ channelId: 'news' }, { stream }),
    'ready',
  ],
  [
    'useContentItem',
    MOCK_PUBLISHED_ARTICLE,
    (stream: Stream) =>
      useContentItem('news', 'newsline-7', 'emergency-call-delays', { stream }),
    'found',
  ],
])('%s: a hung read after a stream gap', (_name, body, useHook, shownStatus) => {
  type Result = UseContentListResult | UseContentItemResult

  it('is error at the deadline; retry aborts the hung request and recovers', async () => {
    const w = world<Result>(body, useHook)
    await until(() => expect(w.now().status).toBe(shownStatus))
    w.server.hold = true
    fakeClock()
    await w.reconnect()
    await w.wait(1)
    await pass(RECHECK_DEADLINE_MS + 100)
    expect(w.now().status).toBe('error')
    expect(w.held[0]?.signal?.aborted).toBe(false)
    act(() => { void w.now().refetch() })
    await w.wait(2)
    expect(w.held[0]?.signal?.aborted).toBe(true)
    expect(w.held[1]?.signal?.aborted).toBe(false)
    expect(w.now().status).toBe('loading')
    await w.settle(1)
    await until(() => expect(w.now().status).toBe(shownStatus))
  })

  it('comes back by itself after a failed resync, with no retry from the reader', async () => {
    const w = world<Result>(body, useHook)
    await until(() => expect(w.now().status).toBe(shownStatus))
    w.server.hold = true
    fakeClock()
    await w.reconnect()
    await w.wait(1)
    await w.fail(0)
    await until(() => expect(w.now().status).toBe('error'))
    const mark = w.log.length
    await pass(RECHECK_RETRY_DELAYS_MS[0])
    await w.wait(2)
    expect(w.log.slice(mark).every(r => r.status === 'error')).toBe(true)
    await w.settle(1)
    await until(() => expect(w.now().status).toBe(shownStatus))
  })

  it('a hung FIRST read (nothing cached) is replaced by retry, not joined', async () => {
    const w = world<Result>(body, (stream: Stream) => useHook(stream))
    await until(() => expect(w.now().status).toBe(shownStatus))
    w.server.hold = true
    await act(async () => { void w.client.resetQueries() })
    await w.wait(1)
    await until(() => expect(w.now().status).toBe('loading'))
    fakeClock()
    await w.reconnect()
    await pass(RECHECK_DEADLINE_MS + 100)
    expect(w.now().status).toBe('error')
    const running = w.held.length
    act(() => { void w.now().refetch() })
    await w.wait(running + 1)
    expect(w.held[running - 1]?.signal?.aborted).toBe(true)
    await w.settle(running)
    await until(() => expect(w.now().status).toBe(shownStatus))
  })
})

describe('useContentList: a key change drops the recheck', () => {
  it('A -> B -> A while withheld starts clean and confirms again', async () => {
    const item = summary({ headline: 'Headline A' })
    const w = world<UseContentListResult, string>(
      { items: [item], nextCursor: null },
      (stream, outletSlug) => useContentList({ channelId: 'news', outletSlug }, { stream }),
      'newsline-7',
    )
    await until(() => expect(w.now().status).toBe('ready'))
    w.server.hold = true
    await w.reconnect()
    await w.wait(1)
    await w.fail(0)
    await until(() => expect(w.now().status).toBe('error'))
    w.server.hold = false
    w.hook.rerender('the-ledger')
    await until(() => expect(w.now().status).toBe('ready'))
    w.server.hold = true
    w.hook.rerender('newsline-7')
    expect(w.now().status).toBe('loading')
    await w.wait(2)
    await w.settle(1)
    await until(() => expect(w.now().status).toBe('ready'))
  })
})

describe('useContentItem after a stream gap', () => {
  const ITEM = MOCK_PUBLISHED_ARTICLE
  const TOMBSTONE = toTombstone(ITEM, retractedFrame(ITEM))

  async function gap() {
    const w = world<UseContentItemResult>(ITEM, stream =>
      useContentItem('news', 'newsline-7', 'emergency-call-delays', { stream }))
    await until(() => expect(w.now().status).toBe('found'))
    w.server.hold = true
    w.server.body = TOMBSTONE
    await w.reconnect()
    await w.wait(1)
    return w
  }

  it('(f) a failed resync read withholds the article, through the retry', async () => {
    const w = await gap()
    await w.fail(0)
    await until(() => expect(w.now().status).toBe('error'))
    expect(w.now().item).toBeUndefined()
    const mark = w.log.length
    act(() => { void w.now().refetch() })
    await w.wait(2)
    await until(() => expect(w.now().status).toBe('loading'))
    expect(w.log.slice(mark).every(r => r.item === undefined)).toBe(true)
    await w.settle(1)
    await until(() => expect(w.now().status).toBe('tombstone'))
  })

  it('(g) a successful resync read shows the tombstone, with no loading in between', async () => {
    const w = await gap()
    const mark = w.log.length
    expect(w.now().status).toBe('found')
    await w.settle(0)
    await until(() => expect(w.now().status).toBe('tombstone'))
    expect(w.log.slice(mark).every(r => r.status === 'found' || r.status === 'tombstone'))
      .toBe(true)
  })

  it('a read already in flight at reconnect does not satisfy the recheck', async () => {
    const w = world<UseContentItemResult>(ITEM, stream =>
      useContentItem('news', 'newsline-7', 'emergency-call-delays', { stream }))
    await until(() => expect(w.now().status).toBe('found'))
    w.server.hold = true
    act(() => { void w.now().refetch() })
    await w.wait(1)
    await w.reconnect()
    await w.settle(0)
    await w.wait(2)
    expect(w.now().status).toBe('found')
    await w.fail(1)
    await until(() => expect(w.now().status).toBe('error'))
    expect(w.now().item).toBeUndefined()
  })

  it('a second reconnect while withheld stays withheld, as error', async () => {
    const w = await gap()
    await w.fail(0)
    await until(() => expect(w.now().status).toBe('error'))
    const mark = w.log.length
    await w.reconnect()
    await w.wait(2)
    expect(w.log.slice(mark).every(r => r.status === 'error' && r.item === undefined)).toBe(true)
  }, 10_000)

  it('a retraction heard before a reconnect holds until a later read verifies it', async () => {
    const w = world<UseContentItemResult>(ITEM, stream =>
      useContentItem('news', 'newsline-7', 'emergency-call-delays', { stream }))
    await until(() => expect(w.now().status).toBe('found'))
    w.server.hold = true
    // The server is behind the frame: reads still answer with the published article.
    await w.emit('ContentRetracted', retractedFrame(ITEM))
    await w.wait(1)
    await w.settle(0)
    await w.reconnect()
    expect(w.now().status).toBe('tombstone')
    await w.wait(2)
    expect(w.now().status).toBe('tombstone')
    await w.settle(1)
    // A read begun after the reconnect says published: server truth wins (a restore).
    await until(() => expect(w.now().status).toBe('found'))
  }, 10_000)
})
