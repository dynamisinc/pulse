/**
 * `useContentList` / `useContentItem` after a STREAM GAP under a mounted, confirmed hook
 * (Critical: retracted content is never shown). A story retracted during the gap sends no frame to
 * this client, so it is still cached; if the resync read FAILS the cache must be withheld until a
 * read begun after the reconnect succeeds. A read that succeeds keeps the rows on screen
 * throughout (NFR-002). See RECHECK in `readConfirmation.ts`.
 *
 * StrictMode; every render logged; the fake server answers with the state it had WHEN THE READ WAS
 * MADE and ignores the abort signal.
 */

import { StrictMode, type ReactNode } from 'react'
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
import { useContentItem, type UseContentItemResult } from './useContentItem'
import { useContentList, type UseContentListResult } from './useContentList'

vi.mock('@/core/exerciseContext', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/exerciseContext')>()
  return { ...actual, useExerciseContext: vi.fn() }
})

beforeEach(() => {
  ;(useExerciseContext as Mock).mockReturnValue({ exerciseId: 'ex-1', timeZone: 'America/Chicago' })
})
afterEach(() => vi.restoreAllMocks())

/** Longer than the scheduler's 2 s window, for a read that waits for it to close. */
const PAST_WINDOW = { timeout: 4000 }

interface Stream {
  readonly connection: FakeConnection
  readonly scheduleFrame: FrameScheduler
}

/** A mounted hook over a server whose answer (`body`) is fixed when each read is made. */
function world<T>(initial: unknown, useHook: (stream: Stream) => T) {
  const connection = new FakeConnection()
  const frames = manualFrames()
  const made = makeWrapper()
  const Strict = ({ children }: { children: ReactNode }) => (
    <StrictMode><made.Wrapper>{children}</made.Wrapper></StrictMode>
  )
  const server = { hold: false, body: initial }
  const held: { resolve: () => void; reject: () => void }[] = []
  vi.spyOn(api, 'get').mockImplementation(() => {
    const data = server.body
    if (!server.hold) return Promise.resolve({ data } as AxiosResponse)
    return new Promise<AxiosResponse>((resolve, reject) => {
      held.push({
        resolve: () => resolve({ data } as AxiosResponse),
        reject: () => reject(new Error('down')),
      })
    })
  })
  const log: T[] = []
  const hook = renderHook(() => {
    const result = useHook({ connection, scheduleFrame: frames.scheduleFrame })
    log.push(result)
    return result
  }, { wrapper: Strict })
  return {
    hook,
    log,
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
    wait: (count: number) => waitFor(() => expect(held.length).toBe(count), PAST_WINDOW),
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
    await waitFor(() => expect(w.now().status).toBe('ready'))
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
    await waitFor(() => expect(world_.w.now().status).toBe('error'))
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
    await waitFor(() => expect(w.now().status).toBe('loading'))
    expectWithheld(w.now(), 'loading')
    expect(w.log.slice(mark).every(r => r.items.length === 0)).toBe(true)
  })

  it('(c) a successful retry brings the rows back without the retracted story', async () => {
    const { w } = await failedResync()
    const mark = w.log.length
    act(() => { void w.now().refetch() })
    await w.wait(2)
    await w.settle(1)
    await waitFor(() => expect(w.now().status).toBe('ready'))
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
    await waitFor(() => expect(headlines(w.now())).toEqual(['Headline B']))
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
    await waitFor(() => expect(w.now().status).toBe('error'))
    expectWithheld(w.now(), 'error')
  })

  it('a second reconnect while withheld does not bring the stale rows back', async () => {
    const { w } = await failedResync()
    const mark = w.log.length
    await w.reconnect()
    expectWithheld(w.now(), 'error')
    await w.wait(2)
    await waitFor(() => expect(w.now().status).toBe('loading'))
    await w.settle(1)
    await waitFor(() => expect(w.now().status).toBe('ready'))
    expect(headlines(w.now())).toEqual(['Headline B'])
    expect(JSON.stringify(w.log.slice(mark).map(r => r.items))).not.toContain('Headline A')
  }, 10_000)

  it('a frame merged after the failure keeps the error state (and so the retry)', async () => {
    const { w } = await failedResync()
    await w.emit('ContentPublished', row('NEW'))
    // The merge writes the cache, which clears the query's own error flag.
    await waitFor(() => expect(w.now().error).toBeNull())
    expectWithheld(w.now(), 'error')
  })
})

describe('useContentItem after a stream gap', () => {
  const ITEM = MOCK_PUBLISHED_ARTICLE
  const TOMBSTONE = toTombstone(ITEM, retractedFrame(ITEM))

  async function gap() {
    const w = world<UseContentItemResult>(ITEM, stream =>
      useContentItem('news', 'newsline-7', 'emergency-call-delays', { stream }))
    await waitFor(() => expect(w.now().status).toBe('found'))
    w.server.hold = true
    w.server.body = TOMBSTONE
    await w.reconnect()
    await w.wait(1)
    return w
  }

  it('(f) a failed resync read withholds the article, through the retry', async () => {
    const w = await gap()
    await w.fail(0)
    await waitFor(() => expect(w.now().status).toBe('error'))
    expect(w.now().item).toBeUndefined()
    const mark = w.log.length
    act(() => { void w.now().refetch() })
    await w.wait(2)
    await waitFor(() => expect(w.now().status).toBe('loading'))
    expect(w.log.slice(mark).every(r => r.item === undefined)).toBe(true)
    await w.settle(1)
    await waitFor(() => expect(w.now().status).toBe('tombstone'))
  })

  it('(g) a successful resync read shows the tombstone, with no loading in between', async () => {
    const w = await gap()
    const mark = w.log.length
    expect(w.now().status).toBe('found')
    await w.settle(0)
    await waitFor(() => expect(w.now().status).toBe('tombstone'))
    expect(w.log.slice(mark).every(r => r.status === 'found' || r.status === 'tombstone'))
      .toBe(true)
  })
})
