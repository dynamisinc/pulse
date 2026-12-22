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
import { InfiniteQueryObserver, onlineManager } from '@tanstack/react-query'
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
import { fetchContentPage } from './contentApi'
import { contentListKey } from './queryKeys'
import { stampRead } from './readConfirmation'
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
  /** A SECOND observer of the same key that is not a hook (another reader of the cache). */
  const rawObserver = () => {
    const filters = { outletSlug: 'newsline-7' }
    const queryKey = contentListKey('ex-1', 'news', filters)
    const observer = new InfiniteQueryObserver(made.client, {
      queryKey,
      // The same queryFn contract as the hook's (it is the query's options after this observer
      // sets them), so its reads are stamped like the hook's own.
      queryFn: ({ pageParam, signal }) => {
        stampRead(made.client, queryKey, signal, pageParam === null)
        return fetchContentPage('news', filters, pageParam, signal)
      },
      initialPageParam: null as string | null,
      getNextPageParam: (last: { nextCursor: string | null }) => last.nextCursor,
    })
    const unsubscribe = observer.subscribe(() => undefined)
    return { observer, unsubscribe }
  }
  const cache = () => made.client.getQueryData(contentListKey('ex-1', 'news', { outletSlug: 'newsline-7' }))
  return {
    connection, frames, made, truth, server, log, mount, emit, wait, settle, fail, cache,
    rawObserver,
  }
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

/** Waits until no new read has started for a moment (a re-read made by the hook has begun). */
async function quiet(w: ReturnType<typeof world>) {
  let last = -1
  while (last !== w.server.calls.length) {
    last = w.server.calls.length
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)) })
  }
}

describe('only a FULL read confirms: a load-more or a cancelled read never does (Gate 1 M-1, M-2)', () => {
  /** Opens page 1 only (cache HAS a next cursor), leaves; the server then drops A. */
  async function cachedWithNextCursor(w: ReturnType<typeof world>) {
    const a = row('A')
    w.truth['newsline-7'] = [[a], [row('C')]]
    const first = w.mount()
    await waitFor(() => expect(first.result.current.status).toBe('ready'))
    expect(first.result.current.hasNextPage).toBe(true)
    first.unmount()
    w.truth['newsline-7'] = [[row('B')], [row('C')]]
    w.server.hold = true
    w.server.all = 0
    return a
  }
  const lastFull = (w: ReturnType<typeof world>) =>
    w.server.calls.map((c, i) => ({ c, i })).filter(({ c }) => c.cursor === null).pop()

  it('the hook\'s own fetchNextPage is inert while unconfirmed (no read, no rows, hasNextPage false)', async () => {
    const w = world()
    await cachedWithNextCursor(w)
    const mark = w.log.length
    const second = w.mount()
    await w.wait(1)
    expect(second.result.current.hasNextPage).toBe(false)
    await act(async () => { await second.result.current.fetchNextPage() })
    expect(w.server.calls).toHaveLength(1) // it did not cancel the confirming read or read page 2
    expect(second.result.current.status).toBe('loading')
    await w.settle(0)
    await waitFor(() => expect(second.result.current.status).toBe('ready'))
    expect(w.log.slice(mark).every(r => r.hasNextPage === false || r.status === 'ready')).toBe(true)
    expect(headlines(second.result.current)).toEqual(['Headline B', 'Headline C'].slice(0, 1))
  })

  it('a load-more by another observer (cursor present) cancels the confirming read but never confirms', async () => {
    const w = world()
    const a = await cachedWithNextCursor(w)
    const mark = w.log.length
    const second = w.mount()
    await w.wait(1)
    const raw = w.rawObserver()
    await act(async () => { void raw.observer.fetchNextPage() })
    // Resolve every read made so far (the cancelled ones are ignored): still nothing confirmed
    // unless a FULL read after the baseline lands.
    await act(async () => { for (const call of w.server.calls) call.resolve() })
    expect(seen(w.log.slice(mark))).not.toContain(a.headline)
    // the load-more settled, so the hook re-read (self-heal) its cancelled confirming read
    await quiet(w)
    expect(w.server.calls.length).toBeGreaterThan(2)
    expect(second.result.current.status).toBe('loading')
    expect(second.result.current.items).toEqual([])
    const full = lastFull(w)
    expect(full?.i).toBe(w.server.calls.length - 1)
    // The full read refetches both cached pages: settle each as it is asked for.
    for (let round = 0; round < 4 && second.result.current.status !== 'ready'; round += 1) {
      const from = w.server.calls.findIndex(c => c === full?.c)
      await act(async () => { for (const call of w.server.calls.slice(from)) call.resolve() })
      await quiet(w)
    }
    await waitFor(() => expect(second.result.current.status).toBe('ready'))
    expect(seen(w.log.slice(mark))).not.toContain(a.headline)
    expect(headlines(second.result.current)).toContain('Headline B')
    raw.unsubscribe()
  })

  it('an EMPTY load-more by another observer cancels the confirming read and must not credit it', async () => {
    const w = world()
    const a = row('A')
    w.truth['newsline-7'] = [[a, row('X')]] // one page, nextCursor null: a load-more is empty
    const first = w.mount()
    await waitFor(() => expect(first.result.current.status).toBe('ready'))
    first.unmount()
    w.truth['newsline-7'] = [[row('X')]] // A retracted while away
    w.server.hold = true
    const mark = w.log.length
    const second = w.mount()
    await w.wait(1) // the confirming read B, held with a stale... no: A is already gone in B
    const raw = w.rawObserver()
    // Make B's snapshot stale on purpose: an older read that still carries A is the cached data.
    // No next page: a success that never calls the queryFn.
    await act(async () => { void raw.observer.fetchNextPage() })
    await quiet(w)
    expect(w.server.calls.length).toBeGreaterThan(1) // self-heal re-read
    expect(second.result.current.status).toBe('loading')
    expect(second.result.current.items).toEqual([])
    expect(seen(w.log.slice(mark))).not.toContain(a.headline)
    expect(seen(w.log.slice(mark))).not.toContain('Secret dek A')
    const full = lastFull(w)
    expect(full?.i).toBe(w.server.calls.length - 1)
    await act(async () => { full?.c.resolve() })
    await waitFor(() => expect(second.result.current.status).toBe('ready'))
    expect(seen(w.log.slice(mark))).not.toContain(a.headline)
    raw.unsubscribe()
  })

  it('a load-more made by ANOTHER HOOK instance does not confirm a baseline whose read failed', async () => {
    const w = world()
    const a = row('A')
    w.truth['newsline-7'] = [[a], [row('C')]]
    const h1 = w.mount()
    await waitFor(() => expect(h1.result.current.status).toBe('ready'))
    w.truth['newsline-7'] = [[row('B')], [row('C')]] // A retracted; h1 never heard
    w.server.hold = true
    const h2Log: UseContentListResult[] = []
    const h2 = w.mount(PARAMS, h2Log)
    await w.wait(1)
    await w.fail(0)
    await waitFor(() => expect(h2.result.current.status).toBe('error'))
    // h1 is confirmed and loads more: a successful non-full read of the same query.
    w.server.hold = false
    await act(async () => { await h1.result.current.fetchNextPage() })
    // h2 must not be confirmed by it: it never shows A (its cache still holds A on page 1).
    expect(seen(h2Log)).not.toContain(a.headline)
    expect(seen(h2Log)).not.toContain('Secret dek A')
    await waitFor(() => expect(h2.result.current.status).toBe('ready'))
    expect(seen(h2Log)).not.toContain(a.headline)
  })
})

describe('self-healing: a cancelled confirming read is re-read, a failed one is not', () => {
  it('an external cancel of the confirming read recovers to rows with no frame', async () => {
    const w = world()
    w.truth['newsline-7'] = [[row('A'), row('B')]]
    const first = w.mount()
    await waitFor(() => expect(first.result.current.status).toBe('ready'))
    first.unmount()
    w.server.hold = true
    const second = w.mount()
    await w.wait(1)
    await act(async () => {
      await w.made.client.cancelQueries({ queryKey: contentListKey('ex-1', 'news', { outletSlug: 'newsline-7' }) })
    })
    await w.wait(2) // re-read started by the hook itself
    expect(second.result.current.status).toBe('loading')
    await w.settle(1)
    await waitFor(() => expect(second.result.current.status).toBe('ready'))
    expect(second.result.current.items).toHaveLength(2)
  })

  it('a FAILED confirming read surfaces as error and is not retried in a loop', async () => {
    const w = world()
    w.truth['newsline-7'] = [[row('A')]]
    const first = w.mount()
    await waitFor(() => expect(first.result.current.status).toBe('ready'))
    first.unmount()
    w.server.hold = true
    const second = w.mount()
    await w.wait(1)
    await w.fail(0)
    await waitFor(() => expect(second.result.current.status).toBe('error'))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
    expect(w.server.calls).toHaveLength(1)
    expect(second.result.current.status).toBe('error')
  })

  it('offline: a pre-baseline fetch PAUSED by another observer is replaced; it confirms once online', async () => {
    const w = world()
    const a = row('A')
    w.truth['newsline-7'] = [[a, row('B')]]
    const keeper = w.mount()
    await waitFor(() => expect(keeper.result.current.status).toBe('ready'))
    onlineManager.setOnline(false)
    try {
      act(() => { void keeper.result.current.refetch() }) // pauses before reaching the transport
      w.truth['newsline-7'] = [[row('B')]]
      const lateLog: UseContentListResult[] = []
      const late = w.mount(PARAMS, lateLog)
      await act(async () => { await Promise.resolve() })
      expect(late.result.current.status).toBe('loading')
      expect(late.result.current.items).toEqual([])
      onlineManager.setOnline(true)
      await waitFor(() => expect(late.result.current.status).toBe('ready'))
      expect(headlines(late.result.current)).toEqual(['Headline B'])
      expect(seen(lateLog)).not.toContain(a.headline)
    } finally {
      onlineManager.setOnline(true)
    }
  })
})

describe('error ownership: while withheld, `error` is only THIS baseline\'s own failed read', () => {
  it('an EARLIER failed background refetch does not show error during the next confirming read', async () => {
    const w = world()
    w.truth['newsline-7'] = [[row('A'), row('B')]]
    const first = w.mount()
    await waitFor(() => expect(first.result.current.status).toBe('ready'))
    w.server.hold = true
    act(() => { void first.result.current.refetch() })
    await w.wait(1)
    await w.fail(0) // the query is now error-with-data (React Query keeps status 'error')
    expect(first.result.current.status).toBe('ready')
    first.unmount()
    const mark = w.log.length
    const second = w.mount()
    await w.wait(2)
    expect(second.result.current.status).toBe('loading')
    expect(w.log.slice(mark).every(r => r.status === 'loading')).toBe(true)
    await w.settle(1)
    await waitFor(() => expect(second.result.current.status).toBe('ready'))
    expect(w.log.slice(mark).every(r => r.status !== 'error')).toBe(true)
  })

  it('this baseline\'s own failure is error; the retry goes loading, then rows', async () => {
    const w = world()
    w.truth['newsline-7'] = [[row('A')]]
    const first = w.mount()
    await waitFor(() => expect(first.result.current.status).toBe('ready'))
    first.unmount()
    w.server.hold = true
    const second = w.mount()
    await w.wait(1)
    await w.fail(0)
    await waitFor(() => expect(second.result.current.status).toBe('error'))
    const mark = w.log.length
    act(() => { void second.result.current.refetch() }) // the retry button
    await w.wait(2)
    expect(second.result.current.status).toBe('loading')
    expect(second.result.current.items).toEqual([])
    await w.settle(1)
    await waitFor(() => expect(second.result.current.status).toBe('ready'))
    expect(w.log.slice(mark).every(r => r.status !== 'error')).toBe(true)
  })
})

describe('a baseline never dead-ends in loading (heal skips only this baseline\'s own failure)', () => {
  const KEY = contentListKey('ex-1', 'news', { outletSlug: 'newsline-7' })

  it('S1: an earlier failed refetch, then the confirming read is cancelled (revert): it is re-read', async () => {
    const w = world()
    w.truth['newsline-7'] = [[row('A'), row('B')]]
    const first = w.mount()
    await waitFor(() => expect(first.result.current.status).toBe('ready'))
    w.server.hold = true
    act(() => { void first.result.current.refetch() })
    await w.wait(1)
    await w.fail(0) // error-with-data
    first.unmount()
    const second = w.mount()
    await w.wait(2)
    // reverts to the earlier error state
    await act(async () => { await w.made.client.cancelQueries({ queryKey: KEY }) })
    await quiet(w)
    expect(w.server.calls.length).toBeGreaterThan(2) // a read was started, not a dead end
    expect(second.result.current.status).toBe('loading')
    await w.settle(w.server.calls.length - 1)
    await waitFor(() => expect(second.result.current.status).toBe('ready'))
  })

  it('S4: another observer\'s load-more cancels the confirming read and FAILS: it is re-read', async () => {
    const w = world()
    w.truth['newsline-7'] = [[row('A')], [row('C')]]
    const first = w.mount()
    await waitFor(() => expect(first.result.current.status).toBe('ready'))
    first.unmount()
    w.server.hold = true
    const second = w.mount()
    await w.wait(1)
    const raw = w.rawObserver()
    await act(async () => { void raw.observer.fetchNextPage().catch(() => undefined) })
    await w.wait(2)
    await w.fail(1) // the load-more fails
    await quiet(w)
    expect(w.server.calls.length).toBeGreaterThan(2)
    expect(second.result.current.status).toBe('loading')
    for (let round = 0; round < 4 && second.result.current.status !== 'ready'; round += 1) {
      await act(async () => { for (const call of w.server.calls.slice(2)) call.resolve() })
      await quiet(w)
    }
    await waitFor(() => expect(second.result.current.status).toBe('ready'))
    raw.unsubscribe()
  })

  it('a baseline whose own read fails makes exactly one request and shows error', async () => {
    const w = world()
    w.truth['newsline-7'] = [[row('A')]]
    const first = w.mount()
    await waitFor(() => expect(first.result.current.status).toBe('ready'))
    first.unmount()
    w.server.hold = true
    const second = w.mount()
    await w.wait(1)
    await w.fail(0)
    await quiet(w)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
    expect(w.server.calls).toHaveLength(1)
    expect(second.result.current.status).toBe('error')
  })

  it('a non-revert cancel (a CancelledError error action) is not this baseline\'s failure', async () => {
    const w = world()
    w.truth['newsline-7'] = [[row('A')]]
    const first = w.mount()
    await waitFor(() => expect(first.result.current.status).toBe('ready'))
    first.unmount()
    w.server.hold = true
    const mark = w.log.length
    const second = w.mount()
    await w.wait(1)
    await act(async () => {
      await w.made.client.cancelQueries({ queryKey: KEY }, { revert: false })
    })
    await quiet(w)
    expect(w.server.calls.length).toBeGreaterThan(1) // re-read, not parked in error
    expect(second.result.current.status).toBe('loading')
    expect(w.log.slice(mark).every(r => r.status !== 'error')).toBe(true)
    await w.settle(w.server.calls.length - 1)
    await waitFor(() => expect(second.result.current.status).toBe('ready'))
  })
})
