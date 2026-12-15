/**
 * `useContentList` fails closed on a list this baseline has not confirmed (the list twin of the
 * item rule in `contentHooks.retraction.test.tsx`; Critical: a retracted article's headline and
 * dek are never shown, so a CACHED list is not exposed until a read that started after the mount
 * / key change / recreated query has succeeded). See `readConfirmation.ts`.
 *
 * Every test runs under StrictMode, logs EVERY render of the hook, and asserts the retracted row
 * (its headline AND dek) is in NO render. The fake server answers with the state it had WHEN THE
 * READ WAS MADE (so a held read resolves stale, like a real slow one) and ignores the abort
 * signal (the worst case: the transport never stops a cancelled read by itself).
 */

import { StrictMode, type ReactNode } from 'react'
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { AxiosResponse } from 'axios'
import { useExerciseContext } from '@/core/exerciseContext'
import { api } from '@/core/services/api'
import type { ChannelContentSummaryDto } from '../contract'
import {
  FakeConnection,
  axiosError,
  makeWrapper,
  manualFrames,
  retractedFrame,
  revisedFrame,
  summary,
} from './dataTestUtils'
import { contentListKey } from './queryKeys'
import { useContentList, type UseContentListParams, type UseContentListResult } from './useContentList'

vi.mock('@/core/exerciseContext', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/exerciseContext')>()
  return { ...actual, useExerciseContext: vi.fn() }
})

beforeEach(() => {
  ;(useExerciseContext as Mock).mockReturnValue({ exerciseId: 'ex-1', timeZone: 'America/Chicago' })
})
afterEach(() => {
  vi.restoreAllMocks()
})

const PARAMS: UseContentListParams = { channelId: 'news', outletSlug: 'newsline-7' }
const ok = (data: unknown) => ({ data }) as AxiosResponse

function row(label: string, over: Partial<ChannelContentSummaryDto> = {}) {
  return summary({ headline: `Headline ${label}`, dek: `Secret dek ${label}`, ...over })
}

interface HeldCall {
  readonly cursor: string | null
  readonly outlet: unknown
  /** Resolves with what the server held WHEN THE READ WAS MADE. */
  readonly resolve: () => void
  readonly reject: (error: Error) => void
}

function world() {
  const connection = new FakeConnection()
  const frames = manualFrames()
  const options = { stream: { connection, scheduleFrame: frames.scheduleFrame } }
  const made = makeWrapper()
  const Strict = ({ children }: { children: ReactNode }) => (
    <StrictMode><made.Wrapper>{children}</made.Wrapper></StrictMode>
  )

  /** Server truth per outlet: pages of rows (cursor `c<i>` is page i). */
  const truth: Record<string, ChannelContentSummaryDto[][]> = {}
  const server = { hold: false, calls: [] as HeldCall[], all: 0 }
  vi.spyOn(api, 'get').mockImplementation((_url, config) => {
    const params = (config?.params ?? {}) as Record<string, unknown>
    const outlet = params.outlet
    const cursor = typeof params.cursor === 'string' ? params.cursor : null
    const index = cursor === null ? 0 : Number(cursor.slice(1))
    const pages = truth[String(outlet)] ?? []
    // The response is fixed NOW; the signal is never looked at.
    const body = {
      items: pages[index] ?? [],
      nextCursor: index + 1 < pages.length ? `c${index + 1}` : null,
    }
    server.all += 1
    if (!server.hold) return Promise.resolve(ok(body))
    return new Promise<AxiosResponse>((resolve, reject) => {
      server.calls.push({
        cursor,
        outlet,
        resolve: () => resolve(ok(body)),
        reject,
      })
    })
  })

  const log: UseContentListResult[] = []
  const mount = (params: UseContentListParams = PARAMS, into: UseContentListResult[] = log) =>
    renderHook(
      ({ p }: { p: UseContentListParams }) => {
        const result = useContentList(p, options)
        into.push(result)
        return result
      },
      { wrapper: Strict, initialProps: { p: params } },
    )
  const emit = (name: string, payload: unknown) => act(() => {
    connection.emit(name, payload)
    frames.tick()
  })
  const wait = (count: number) => waitFor(() => expect(server.calls.length).toBe(count))
  const settle = (index: number) => act(async () => { server.calls[index]?.resolve() })
  const fail = (index: number) => act(async () => { server.calls[index]?.reject(new Error('down')) })
  const cache = () => made.client.getQueryData(contentListKey('ex-1', 'news', { outletSlug: 'newsline-7' }))
  return { connection, frames, made, truth, server, log, mount, emit, wait, settle, fail, cache }
}

const seen = (renders: readonly UseContentListResult[]) => JSON.stringify(renders.map(r => r.items))
const headlines = (r: UseContentListResult) => r.items.map(i => i.headline)

/** Opens the outlet once with `rows` (auto answers), waits for ready, leaves. */
async function openThenLeave(w: ReturnType<typeof world>, pages: ChannelContentSummaryDto[][]) {
  w.truth['newsline-7'] = pages
  const first = w.mount()
  await waitFor(() => expect(first.result.current.status).toBe('ready'))
  first.unmount()
  w.server.all = 0
}

describe('a cached list is not exposed until a read after the mount has succeeded', () => {
  it('shows loading (no rows) on re-mount, then the fresh rows; the retracted row is in NO render', async () => {
    const w = world()
    const a = row('A')
    const b = row('B')
    await openThenLeave(w, [[a, b]])
    w.truth['newsline-7'] = [[b]] // A retracted while the list was closed
    w.server.hold = true
    const mark = w.log.length
    const second = w.mount()
    expect(second.result.current.status).toBe('loading')
    expect(second.result.current.items).toEqual([])
    await w.wait(1)
    expect(second.result.current.status).toBe('loading')
    await w.settle(0)
    await waitFor(() => expect(second.result.current.status).toBe('ready'))
    expect(headlines(second.result.current)).toEqual(['Headline B'])
    expect(seen(w.log.slice(mark))).not.toContain('Headline A')
    expect(seen(w.log.slice(mark))).not.toContain('Secret dek A')
  })

  it.each([
    ['ContentPublished', () => summary({ headline: 'Headline NEW' })],
    ['ContentRevised', (a: ChannelContentSummaryDto) => revisedFrame(a, { headline: 'Rewritten A' })],
    ['ContentRetracted', (a: ChannelContentSummaryDto) => retractedFrame(a)],
  ])('a %s frame merged while unconfirmed does not confirm the stale rows', async (name, make) => {
    const w = world()
    const a = row('A')
    const b = row('B')
    await openThenLeave(w, [[a, b]])
    w.truth['newsline-7'] = [[b]]
    w.server.hold = true
    const mark = w.log.length
    const second = w.mount()
    await w.wait(1)
    // The merge writes the cache (setQueryData advances dataUpdateCount) but is not a read.
    await w.emit(name, make(a))
    expect(second.result.current.status).toBe('loading')
    expect(second.result.current.items).toEqual([])
    await w.settle(0)
    await waitFor(() => expect(second.result.current.status).toBe('ready'))
    expect(headlines(second.result.current)).not.toContain('Headline A')
    expect(headlines(second.result.current)).not.toContain('Rewritten A')
    expect(seen(w.log.slice(mark))).not.toContain('Headline A')
    expect(seen(w.log.slice(mark))).not.toContain('Secret dek A')
    expect(seen(w.log.slice(mark))).not.toContain('Rewritten A')
    expect(w.log.slice(mark).every(r => r.items.length === 0 || r.status === 'ready')).toBe(true)
  })

  it('a FAILED confirming read is the error state, never the cached rows', async () => {
    const w = world()
    await openThenLeave(w, [[row('A'), row('B')]])
    w.server.hold = true
    const mark = w.log.length
    const second = w.mount()
    await w.wait(1)
    await w.fail(0)
    await waitFor(() => expect(second.result.current.status).toBe('error'))
    expect(second.result.current.items).toEqual([])
    expect(seen(w.log.slice(mark))).not.toContain('Headline')
  })

  it('identical data from the confirming read still confirms', async () => {
    const w = world()
    await openThenLeave(w, [[row('A'), row('B')]])
    w.server.hold = true
    const second = w.mount()
    await w.wait(1)
    expect(second.result.current.status).toBe('loading')
    await w.settle(0)
    await waitFor(() => expect(second.result.current.status).toBe('ready'))
    expect(headlines(second.result.current)).toEqual(['Headline A', 'Headline B'])
  })

  it('a list cached as a 404 is not withheld (it carries no rows)', async () => {
    const w = world()
    vi.spyOn(api, 'get').mockRejectedValue(axiosError(404))
    const first = w.mount()
    await waitFor(() => expect(first.result.current.status).toBe('not-found'))
    first.unmount()
    vi.spyOn(api, 'get').mockImplementation(() => new Promise<AxiosResponse>(() => undefined))
    const second = w.mount()
    expect(second.result.current.status).toBe('not-found')
    expect(second.result.current.items).toEqual([])
  })
})

describe('what a mounted, confirmed list does', () => {
  async function confirmed(pages: ChannelContentSummaryDto[][]) {
    const w = world()
    w.truth['newsline-7'] = pages
    const view = w.mount()
    await waitFor(() => expect(view.result.current.status).toBe('ready'))
    return { w, view }
  }

  it('keeps its rows through a background refetch, also a failed one (never loading)', async () => {
    const { w, view } = await confirmed([[row('A'), row('B')]])
    w.server.hold = true
    const mark = w.log.length
    act(() => { void view.result.current.refetch() })
    await w.wait(1)
    expect(view.result.current.status).toBe('ready')
    await w.fail(0)
    expect(view.result.current.items).toHaveLength(2)
    expect(w.log.slice(mark).every(r => r.status === 'ready' && r.items.length === 2)).toBe(true)
    // and a succeeding one
    act(() => { void view.result.current.refetch() })
    await w.wait(2)
    await w.settle(1)
    expect(w.log.slice(mark).every(r => r.status === 'ready' && r.items.length === 2)).toBe(true)
  })

  it('keeps its rows through a burst of 100 frames (never loading, never empty)', async () => {
    const { w, view } = await confirmed([[row('A'), row('B')]])
    const mark = w.log.length
    for (let i = 0; i < 100; i += 1) {
      act(() => {
        w.connection.emit('ContentPublished', summary({ headline: `Burst ${i}` }))
        w.frames.tick()
      })
    }
    await act(async () => { await Promise.resolve() })
    expect(view.result.current.status).toBe('ready')
    expect(view.result.current.items.length).toBeGreaterThanOrEqual(2)
    expect(w.log.slice(mark).every(r => r.status === 'ready' && r.items.length >= 2)).toBe(true)
  })

  it('keeps its rows through load-more', async () => {
    const { w, view } = await confirmed([[row('A')], [row('B')]])
    expect(view.result.current.hasNextPage).toBe(true)
    w.server.hold = true
    const mark = w.log.length
    act(() => { void view.result.current.fetchNextPage() })
    await w.wait(1)
    expect(view.result.current.isFetchingNextPage).toBe(true)
    await w.settle(0)
    await waitFor(() => expect(view.result.current.items).toHaveLength(2))
    expect(w.log.slice(mark).every(r => r.status === 'ready' && r.items.length >= 1)).toBe(true)
  })

  it('a key change on a live hook to a cached, fresh list gets its own confirming read', async () => {
    const w = world()
    w.truth.a = [[row('A1')]]
    w.truth.b = [[row('B1'), row('B2')]]
    const bView = w.mount({ channelId: 'news', outletSlug: 'b' })
    await waitFor(() => expect(bView.result.current.status).toBe('ready'))
    const aLog: UseContentListResult[] = []
    const live = w.mount({ channelId: 'news', outletSlug: 'a' }, aLog)
    await waitFor(() => expect(live.result.current.status).toBe('ready'))
    w.server.all = 0
    w.truth.b = [[row('B2')]] // B1 retracted meanwhile
    w.server.hold = true
    const mark = aLog.length
    live.rerender({ p: { channelId: 'news', outletSlug: 'b' } })
    expect(live.result.current.status).toBe('loading')
    expect(live.result.current.items).toEqual([])
    await w.wait(1)
    expect(w.server.calls[0]?.outlet).toBe('b')
    await w.settle(0)
    await waitFor(() => expect(live.result.current.status).toBe('ready'))
    expect(headlines(live.result.current)).toEqual(['Headline B2'])
    expect(seen(aLog.slice(mark))).not.toContain('Headline B1')
    expect(w.server.all).toBe(1)
  })
})

describe('a read in flight from before the baseline cannot confirm', () => {
  it('revise-triggered refetch in flight, unmount, retraction while away, remount, old read resolves stale', async () => {
    const w = world()
    const a = row('A')
    const b = row('B')
    w.truth['newsline-7'] = [[a, b]]
    const first = w.mount()
    await waitFor(() => expect(first.result.current.status).toBe('ready'))
    w.server.hold = true
    act(() => { void first.result.current.refetch() }) // the old read: stale snapshot with A
    await w.wait(1)
    first.unmount()
    w.truth['newsline-7'] = [[b]] // retracted while away
    const mark = w.log.length
    const second = w.mount()
    await w.wait(2)
    await w.settle(0) // the OLD read resolves with the stale list
    expect(second.result.current.status).toBe('loading')
    expect(second.result.current.items).toEqual([])
    await w.settle(1)
    await waitFor(() => expect(second.result.current.status).toBe('ready'))
    expect(headlines(second.result.current)).toEqual(['Headline B'])
    expect(seen(w.log.slice(mark))).not.toContain('Headline A')
    expect(seen(w.log.slice(mark))).not.toContain('Secret dek A')
  })

  it('a read another still-mounted observer keeps alive does not confirm a new mount; it is replaced', async () => {
    const w = world()
    const a = row('A')
    const b = row('B')
    w.truth['newsline-7'] = [[a, b]]
    const keeper = w.mount()
    await waitFor(() => expect(keeper.result.current.status).toBe('ready'))
    w.server.hold = true
    act(() => { void keeper.result.current.refetch() }) // in flight, stale snapshot with A
    await w.wait(1)
    w.truth['newsline-7'] = [[b]]
    const lateLog: UseContentListResult[] = []
    const late = w.mount(PARAMS, lateLog) // a second observer: a new baseline AFTER that read began
    await w.wait(2) // its own confirming read replaced the old one
    await w.settle(0) // the stale read resolves (cancelled by the new one: ignored)
    expect(late.result.current.status).toBe('loading')
    await w.settle(1)
    await waitFor(() => expect(late.result.current.status).toBe('ready'))
    expect(seen(lateLog)).not.toContain('Headline A')
  })
})

describe('read counts under StrictMode', () => {
  it('one read for an ordinary first mount and one for a warm re-open', async () => {
    const w = world()
    w.truth['newsline-7'] = [[row('A')]]
    const first = w.mount()
    await waitFor(() => expect(first.result.current.status).toBe('ready'))
    await act(async () => { await Promise.resolve() })
    expect(w.server.all).toBe(1)
    first.unmount()
    const second = w.mount()
    await waitFor(() => expect(second.result.current.status).toBe('ready'))
    await act(async () => { await Promise.resolve() })
    expect(w.server.all).toBe(2)
  })
})

describe('paged lists', () => {
  it('re-mount refetches every loaded page and exposes nothing until ALL have landed', async () => {
    const w = world()
    const a = row('A')
    const b = row('B')
    const c = row('C')
    w.truth['newsline-7'] = [[a, b], [c]]
    const first = w.mount()
    await waitFor(() => expect(first.result.current.status).toBe('ready'))
    await act(async () => { await first.result.current.fetchNextPage() })
    await waitFor(() => expect(first.result.current.items).toHaveLength(3))
    first.unmount()
    w.truth['newsline-7'] = [[a, b], [row('D')]] // C (a LATER cached page) was retracted
    w.server.hold = true
    const mark = w.log.length
    const second = w.mount()
    await w.wait(1)
    expect(second.result.current.status).toBe('loading')
    await w.settle(0) // page 1 is fresh, page 2 still to come
    await w.wait(2)
    expect(second.result.current.status).toBe('loading')
    expect(second.result.current.items).toEqual([])
    expect(second.result.current.hasNextPage).toBe(false)
    await w.settle(1)
    await waitFor(() => expect(second.result.current.status).toBe('ready'))
    expect(headlines(second.result.current)).toEqual(['Headline A', 'Headline B', 'Headline D'])
    expect(seen(w.log.slice(mark))).not.toContain('Headline C')
    expect(seen(w.log.slice(mark))).not.toContain('Secret dek C')
  })

  it('a failed later page is the error state, no rows from page 1 or the cache', async () => {
    const w = world()
    w.truth['newsline-7'] = [[row('A')], [row('C')]]
    const first = w.mount()
    await waitFor(() => expect(first.result.current.status).toBe('ready'))
    await act(async () => { await first.result.current.fetchNextPage() })
    await waitFor(() => expect(first.result.current.items).toHaveLength(2))
    first.unmount()
    w.server.hold = true
    const mark = w.log.length
    const second = w.mount()
    await w.wait(1)
    await w.settle(0)
    await w.wait(2)
    await w.fail(1)
    await waitFor(() => expect(second.result.current.status).toBe('error'))
    expect(seen(w.log.slice(mark))).not.toContain('Headline')
  })
})

describe('featured and filtered lists use the same rule', () => {
  it('a featured list re-mounts loading, not the cached rows', async () => {
    const w = world()
    const lead = row('LEAD', { featured: true })
    vi.spyOn(api, 'get').mockImplementation(() => Promise.resolve(ok({ items: [lead], nextCursor: null })))
    const first = w.mount({ channelId: 'news', featured: true })
    await waitFor(() => expect(first.result.current.status).toBe('ready'))
    first.unmount()
    let release: () => void = () => undefined
    vi.spyOn(api, 'get').mockImplementation(() => new Promise<AxiosResponse>(resolve => {
      release = () => resolve(ok({ items: [], nextCursor: null }))
    }))
    const second = w.mount({ channelId: 'news', featured: true })
    expect(second.result.current.status).toBe('loading')
    expect(second.result.current.items).toEqual([])
    await act(async () => { release() })
    await waitFor(() => expect(second.result.current.status).toBe('ready'))
    expect(second.result.current.items).toEqual([])
  })
})
