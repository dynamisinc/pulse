/**
 * Burst-review fixes (HIGH-1, MEDIUM-1, MEDIUM-3, LOW-1, LOW-2): the stream-driven refetch is
 * throttled and never cancels a running fetch, the new-story count only counts what the list will
 * show, only the server's genuine 404 is `not-found`, a remount revalidates, and a frame from a
 * previous exercise never reaches the new exercise's cache.
 */

import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { AxiosResponse } from 'axios'
import { useExerciseContext } from '@/core/exerciseContext'
import { api } from '@/core/services/api'
import type { ChannelContentSummaryDto } from '../contract'
import { MOCK_PUBLISHED_ARTICLE, MOCK_RETRACTED_RELEASE } from '../mocks'
import { STREAM_REFETCH_WINDOW_MS } from './cacheWrite'
import {
  FakeConnection,
  axiosError,
  deferred,
  makeWrapper,
  manualFrames,
  retractedFrame,
  summary,
} from './dataTestUtils'
import { contentListKey } from './queryKeys'
import { insertPublished, removeRetracted, type ContentListData } from './streamMerge'
import { useContentItem } from './useContentItem'
import { useContentList } from './useContentList'
import { useOutlets } from './useOutlets'

vi.mock('@/core/exerciseContext', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/exerciseContext')>()
  return { ...actual, useExerciseContext: vi.fn() }
})

beforeEach(() => {
  ;(useExerciseContext as Mock).mockReturnValue({ exerciseId: 'ex-1', timeZone: 'America/Chicago' })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const ok = (data: unknown) => ({ data }) as AxiosResponse
const page = (items: ChannelContentSummaryDto[], nextCursor: string | null = null) =>
  ok({ items, nextCursor })

function stream() {
  const connection = new FakeConnection()
  const frames = manualFrames()
  const options = { stream: { connection, scheduleFrame: frames.scheduleFrame } }
  return { connection, frames, options }
}

function inOutlet(slug: string, over: Partial<ChannelContentSummaryDto> = {}) {
  return summary({
    channelId: 'press',
    outlet: { id: `o-${slug}`, channelId: 'press', slug, name: slug, skinKey: 'wire' },
    ...over,
  })
}

/** A server holding `rows`, one per page (cursor `c<i>`), minus whatever was retracted. */
function fakeServer(rows: ChannelContentSummaryDto[]) {
  const removed = new Set<string>()
  const get = vi.spyOn(api, 'get').mockImplementation((_url, config) => {
    const live = rows.filter(row => !removed.has(row.id))
    const cursor = (config?.params as Record<string, unknown> | undefined)?.cursor
    const index = typeof cursor === 'string' ? Number(cursor.slice(1)) : 0
    const row = live[index]
    return Promise.resolve(
      page(row ? [row] : [], index + 1 < live.length ? `c${index + 1}` : null),
    )
  })
  return { get, removed }
}

async function loadThreePages(
  params: Parameters<typeof useContentList>[0],
  options: ReturnType<typeof stream>['options'],
) {
  const { Wrapper } = makeWrapper()
  const hook = renderHook(() => useContentList(params, options), { wrapper: Wrapper })
  await waitFor(() => expect(hook.result.current.items).toHaveLength(1))
  for (let i = 0; i < 2; i += 1) {
    await act(async () => {
      await hook.result.current.fetchNextPage()
    })
  }
  await waitFor(() => expect(hook.result.current.items).toHaveLength(3))
  return hook
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

/** 120 publishes over one minute (one per 500 ms); returns the list requests they caused. */
async function burst(
  hook: Awaited<ReturnType<typeof loadThreePages>>,
  s: ReturnType<typeof stream>,
  get: ReturnType<typeof fakeServer>['get'],
  make: () => ChannelContentSummaryDto,
) {
  const baseline = get.mock.calls.length
  vi.useFakeTimers()
  for (let i = 0; i < 120; i += 1) {
    act(() => {
      s.connection.emit('ContentPublished', make())
      s.frames.tick()
    })
    await advance(500)
  }
  await advance(STREAM_REFETCH_WINDOW_MS * 2)
  return { requests: get.mock.calls.length - baseline, hook }
}

// One refetch cycle reloads the 3 loaded pages = 3 requests; a 60 s burst spans 30 windows, +1
// for the trailing edge. Unthrottled it would be 120 frames x 3 pages = 360 requests.
const MAX_CYCLES = 60_000 / STREAM_REFETCH_WINDOW_MS + 1
const MAX_REQUESTS = MAX_CYCLES * 3

describe('HIGH-1: a burst of frames does not storm the server', () => {
  it('bounds requests for 120 other-outlet publishes on an outlet-filtered list', async () => {
    const { get } = fakeServer([inOutlet('wire-room'), inOutlet('wire-room'), inOutlet('wire-room')])
    const s = stream()
    const hook = await loadThreePages({ channelId: 'press', outletSlug: 'wire-room', limit: 1 }, s.options)
    const { requests } = await burst(hook, s, get, () => inOutlet('org-newsroom'))
    expect(requests).toBeGreaterThan(0)
    expect(requests).toBeLessThanOrEqual(MAX_REQUESTS)
  })

  it('bounds requests for 120 publishes on a featured list', async () => {
    const { get } = fakeServer([
      summary({ featured: true }), summary({ featured: true }), summary({ featured: true }),
    ])
    const s = stream()
    const hook = await loadThreePages({ channelId: 'news', featured: true, limit: 1 }, s.options)
    const { requests } = await burst(hook, s, get, () => summary())
    expect(requests).toBeGreaterThan(0)
    expect(requests).toBeLessThanOrEqual(MAX_REQUESTS)
  })

  it('lets "Load more" finish and append its page while frames keep arriving', async () => {
    const a = inOutlet('wire-room')
    const b = inOutlet('wire-room')
    const second = deferred<AxiosResponse>()
    vi.spyOn(api, 'get').mockImplementation((_url, config) => {
      const cursor = (config?.params as Record<string, unknown> | undefined)?.cursor
      if (cursor === 'c1') return second.promise
      return Promise.resolve(page([a], 'c1'))
    })
    const s = stream()
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(
      () => useContentList({ channelId: 'press', outletSlug: 'wire-room', limit: 1 }, s.options),
      { wrapper: Wrapper },
    )
    await waitFor(() => expect(result.current.items).toHaveLength(1))
    act(() => {
      void result.current.fetchNextPage()
    })
    await waitFor(() => expect(result.current.isFetchingNextPage).toBe(true))
    for (let i = 0; i < 5; i += 1) {
      act(() => {
        s.connection.emit('ContentPublished', inOutlet('org-newsroom'))
        s.frames.tick()
      })
    }
    expect(result.current.isFetchingNextPage).toBe(true)
    await act(async () => {
      second.resolve(page([b], null))
    })
    await waitFor(() => expect(result.current.items.map(i => i.id)).toEqual([a.id, b.id]))
    expect(result.current.hasNextPage).toBe(false)
  })

  it('removes a retracted row at once and keeps it removed after the trailing refetch', async () => {
    const rows = [inOutlet('wire-room'), inOutlet('wire-room'), inOutlet('wire-room')]
    const { get, removed } = fakeServer(rows)
    const s = stream()
    const hook = await loadThreePages({ channelId: 'press', outletSlug: 'wire-room', limit: 1 }, s.options)
    const victim = rows[1]
    if (!victim) throw new Error('fixture')
    const baseline = get.mock.calls.length
    vi.useFakeTimers()
    removed.add(victim.id)
    act(() => {
      s.connection.emit('ContentPublished', inOutlet('org-newsroom'))
      s.connection.emit('ContentRetracted', retractedFrame(victim))
      s.frames.tick()
    })
    // At once: no timer has advanced, no refetch has completed.
    expect(hook.result.current.items.map(i => i.id)).toEqual([rows[0]?.id, rows[2]?.id])
    for (let i = 0; i < 20; i += 1) {
      act(() => {
        s.connection.emit('ContentPublished', inOutlet('org-newsroom'))
        s.frames.tick()
      })
      await advance(500)
    }
    await advance(STREAM_REFETCH_WINDOW_MS * 2)
    expect(hook.result.current.items.map(i => i.id)).toEqual([rows[0]?.id, rows[2]?.id])
    expect(get.mock.calls.length - baseline).toBeLessThanOrEqual(6 * 3)
  })
})

describe('MEDIUM-1: the new-story count only counts what this list will show', () => {
  it('does not count a category mismatch, and announces only the counted story', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(page([]))
    const s = stream()
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(
      () => useContentList({ channelId: 'news', category: 'Local' }, s.options),
      { wrapper: Wrapper },
    )
    await waitFor(() => expect(result.current.status).toBe('ready'))
    act(() => {
      s.connection.emit('ContentPublished', summary({ category: 'Sports' }))
      s.frames.tick()
    })
    expect(result.current.stream.newItemCount).toBe(0)
    expect(result.current.stream.announcement).toBe('')
    act(() => {
      s.connection.emit('ContentPublished', summary({ category: 'Local' }))
      s.frames.tick()
    })
    expect(result.current.stream.newItemCount).toBe(1)
    expect(result.current.stream.announcement).toBe('1 new story')
    act(() => result.current.stream.clearNewItems())
    expect(result.current.stream.newItemCount).toBe(0)
  })

  it('counts another outlet\'s publish on an outlet-filtered list (it may be a child outlet)', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(page([]))
    const s = stream()
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(
      () => useContentList({ channelId: 'press', outletSlug: 'wire-room' }, s.options),
      { wrapper: Wrapper },
    )
    await waitFor(() => expect(result.current.status).toBe('ready'))
    act(() => {
      s.connection.emit('ContentPublished', inOutlet('org-newsroom'))
      s.frames.tick()
    })
    expect(result.current.stream.newItemCount).toBe(1)
  })
})

describe('MEDIUM-3: only the genuine 404 is not-found', () => {
  it('treats an HTML or JSON-bodied 404 on the list route as an error', async () => {
    vi.spyOn(api, 'get').mockRejectedValue(axiosError(404, '<html>Not Found</html>'))
    const s = stream()
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(() => useContentList({ channelId: 'news' }, s.options), {
      wrapper: Wrapper,
    })
    await waitFor(() => expect(result.current.status).toBe('error'))
  })

  it('treats a bare (empty) 404 on the outlets route as an error, a ProblemDetails 404 as not-found', async () => {
    const get = vi.spyOn(api, 'get').mockRejectedValue(axiosError(404))
    const { Wrapper } = makeWrapper()
    const bare = renderHook(() => useOutlets('news'), { wrapper: Wrapper })
    await waitFor(() => expect(bare.result.current.status).toBe('error'))
    get.mockRejectedValue(axiosError(404, { status: 404, title: 'Not Found' }))
    const problem = renderHook(() => useOutlets('press'), { wrapper: Wrapper })
    await waitFor(() => expect(problem.result.current.status).toBe('not-found'))
  })

  it('treats an HTML 404 on a permalink as an error', async () => {
    vi.spyOn(api, 'get').mockRejectedValue(axiosError(404, '<html>gateway</html>'))
    const s = stream()
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(() => useContentItem('news', 'o', 's', s.options), {
      wrapper: Wrapper,
    })
    await waitFor(() => expect(result.current.status).toBe('error'))
  })

  it('never reports not-found with items, and merges are no-ops on a not-found page', async () => {
    vi.spyOn(api, 'get').mockRejectedValue(axiosError(404))
    const s = stream()
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(() => useContentList({ channelId: 'news' }, s.options), {
      wrapper: Wrapper,
    })
    await waitFor(() => expect(result.current.status).toBe('not-found'))
    act(() => {
      s.connection.emit('ContentPublished', summary())
      s.frames.tick()
    })
    expect(result.current.status).toBe('not-found')
    expect(result.current.items).toEqual([])

    const notFound: ContentListData = {
      pageParams: [null],
      pages: [{ items: [], nextCursor: null, notFound: true }],
    }
    expect(insertPublished(notFound, summary(), {})).toBe(notFound)
    expect(removeRetracted(notFound, 'x')).toBe(notFound)
  })

  it('revalidates a cached not-found list when it is opened again', async () => {
    const get = vi.spyOn(api, 'get').mockRejectedValue(axiosError(404))
    const s = stream()
    const { Wrapper } = makeWrapper()
    const first = renderHook(() => useContentList({ channelId: 'news' }, s.options), {
      wrapper: Wrapper,
    })
    await waitFor(() => expect(first.result.current.status).toBe('not-found'))
    first.unmount()
    const row = summary()
    get.mockResolvedValue(page([row]))
    const second = renderHook(() => useContentList({ channelId: 'news' }, s.options), {
      wrapper: Wrapper,
    })
    await waitFor(() => expect(second.result.current.items.map(i => i.id)).toEqual([row.id]))
  })
})

describe('LOW-1: a re-opened item or list revalidates', () => {
  it('shows the tombstone when the cached article was retracted while it was closed', async () => {
    const tombstone = MOCK_RETRACTED_RELEASE
    const get = vi.spyOn(api, 'get').mockResolvedValue(ok(MOCK_PUBLISHED_ARTICLE))
    const s = stream()
    const { Wrapper } = makeWrapper()
    const first = renderHook(
      () => useContentItem('news', 'newsline-7', 'emergency-call-delays', s.options),
      { wrapper: Wrapper },
    )
    await waitFor(() => expect(first.result.current.status).toBe('found'))
    first.unmount()
    get.mockResolvedValue(ok(tombstone))
    const second = renderHook(
      () => useContentItem('news', 'newsline-7', 'emergency-call-delays', s.options),
      { wrapper: Wrapper },
    )
    // The cached published copy is WITHHELD until a read after this mount confirms it (a
    // retraction while no hook was mounted was never heard) ...
    expect(second.result.current.status).toBe('loading')
    expect(second.result.current.item).toBeUndefined()
    await waitFor(() => expect(second.result.current.status).toBe('tombstone')) // ... then the truth
  })

  it('drops a row retracted while the list was closed', async () => {
    const a = summary()
    const b = summary()
    const get = vi.spyOn(api, 'get').mockResolvedValue(page([a, b]))
    const s = stream()
    const { Wrapper } = makeWrapper()
    const first = renderHook(() => useContentList({ channelId: 'news' }, s.options), {
      wrapper: Wrapper,
    })
    await waitFor(() => expect(first.result.current.items).toHaveLength(2))
    first.unmount()
    get.mockResolvedValue(page([a]))
    const second = renderHook(() => useContentList({ channelId: 'news' }, s.options), {
      wrapper: Wrapper,
    })
    await waitFor(() => expect(second.result.current.items.map(i => i.id)).toEqual([a.id]))
  })
})

describe('LOW-2: frames are bound to their exercise', () => {
  it('drops a frame received for exercise A that flushes after a switch to B', async () => {
    const existing = summary()
    vi.spyOn(api, 'get').mockResolvedValue(page([existing]))
    const s = stream()
    const { Wrapper, client } = makeWrapper()
    const { result, rerender } = renderHook(
      () => useContentList({ channelId: 'news' }, s.options),
      { wrapper: Wrapper },
    )
    await waitFor(() => expect(result.current.items).toHaveLength(1))

    // Received under exercise A, still queued (not flushed) ...
    act(() => {
      s.connection.emit('ContentPublished', summary())
    })
    // ... the session switches to exercise B, whose own list loads ...
    ;(useExerciseContext as Mock).mockReturnValue({ exerciseId: 'ex-2', timeZone: 'America/Chicago' })
    rerender()
    await waitFor(() => expect(result.current.status).toBe('ready'))
    const before = client.getQueryData(contentListKey('ex-2', 'news', {}))
    // ... and only now does the frame flush.
    act(() => {
      s.frames.tick()
    })
    expect(client.getQueryData(contentListKey('ex-2', 'news', {}))).toBe(before)
    expect(result.current.items.map(i => i.id)).toEqual([existing.id])
    expect(result.current.stream.newItemCount).toBe(0)
  })
})
