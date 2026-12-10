/**
 * Story 15 Gate 1 fixes, one test per finding (each fails without its fix):
 *   H-1 child-outlet frames reach a parent outlet's list; H-2 `featured` is an ordering, so a
 *   publish refetches; M-1 a failed background refetch keeps the article; M-2 a frame written
 *   during an in-flight fetch survives it (list and item); M-3 pages are de-duplicated;
 *   L-2 the list result is memoized; L-9 a list 404 is `not-found`.
 */

import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { AxiosResponse } from 'axios'
import { useExerciseContext } from '@/core/exerciseContext'
import { api } from '@/core/services/api'
import type { ChannelContentReadDto, ChannelContentSummaryDto } from '../contract'
import { MOCK_PUBLISHED_ARTICLE } from '../mocks'
import {
  FakeConnection,
  axiosError,
  deferred,
  makeWrapper,
  manualFrames,
  retractedFrame,
  revisedFrame,
  summary,
} from './dataTestUtils'
import { toTombstone } from './streamMerge'
import { useContentItem } from './useContentItem'
import { useContentList } from './useContentList'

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

const ok = (data: unknown) => ({ data }) as AxiosResponse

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

const page = (items: ChannelContentSummaryDto[], nextCursor: string | null = null) =>
  ok({ items, nextCursor })

describe('H-1: child outlets in a parent outlet list', () => {
  it('applies revise and retract by id to a child outlet row', async () => {
    const parentRow = inOutlet('wire-room')
    const childRow = inOutlet('org-newsroom')
    vi.spyOn(api, 'get').mockResolvedValue(page([childRow, parentRow]))
    const { connection, frames, options } = stream()
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(
      () => useContentList({ channelId: 'press', outletSlug: 'wire-room' }, options),
      { wrapper: Wrapper },
    )
    await waitFor(() => expect(result.current.items).toHaveLength(2))

    act(() => {
      connection.emit('ContentRevised', revisedFrame(childRow))
      frames.tick()
    })
    await waitFor(() => expect(result.current.items[0]?.headline).toBe('Rewritten headline'))

    act(() => {
      connection.emit('ContentRetracted', retractedFrame(childRow))
      frames.tick()
    })
    await waitFor(() => expect(result.current.items.map(i => i.id)).toEqual([parentRow.id]))
  })

  it('inserts a publish from the filtered outlet and refetches for any other outlet', async () => {
    const existing = inOutlet('wire-room', { publishedScenarioTime: '2026-12-02T10:00:00Z' })
    const get = vi.spyOn(api, 'get').mockResolvedValue(page([existing]))
    const { connection, frames, options } = stream()
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(
      () => useContentList({ channelId: 'press', outletSlug: 'wire-room' }, options),
      { wrapper: Wrapper },
    )
    await waitFor(() => expect(result.current.items).toHaveLength(1))

    const own = inOutlet('wire-room', { publishedScenarioTime: '2026-12-02T11:00:00Z' })
    act(() => {
      connection.emit('ContentPublished', own)
      frames.tick()
    })
    await waitFor(() => expect(result.current.items[0]?.id).toBe(own.id))
    expect(get).toHaveBeenCalledTimes(1)

    const child = inOutlet('org-newsroom', { publishedScenarioTime: '2026-12-02T12:00:00Z' })
    get.mockResolvedValue(page([child, own, existing]))
    act(() => {
      connection.emit('ContentPublished', child)
      frames.tick()
    })
    await waitFor(() =>
      expect(result.current.items.map(i => i.id)).toEqual([child.id, own.id, existing.id]),
    )
    expect(get).toHaveBeenCalledTimes(2)
  })
})

describe('H-2: featured is an ordering, not a filter', () => {
  it('refetches on a publish (featured or not) instead of merging', async () => {
    const ranked = summary({ featured: true })
    const get = vi.spyOn(api, 'get').mockResolvedValue(page([ranked]))
    const { connection, frames, options } = stream()
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(
      () => useContentList({ channelId: 'news', featured: true }, options),
      { wrapper: Wrapper },
    )
    await waitFor(() => expect(result.current.items).toHaveLength(1))

    const plain = summary({ featured: false, publishedScenarioTime: '2026-12-02T16:00:00Z' })
    get.mockResolvedValue(page([ranked, plain]))
    act(() => {
      connection.emit('ContentPublished', plain)
      frames.tick()
    })
    // A non-featured publish belongs in a featured list (after the ranked rows): server order.
    await waitFor(() => expect(result.current.items.map(i => i.id)).toEqual([ranked.id, plain.id]))
    expect(get).toHaveBeenCalledTimes(2)
  })
})

describe('M-1: a failed background refetch keeps the article', () => {
  it('stays found when only the refetch fails', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue(ok(MOCK_PUBLISHED_ARTICLE))
    const opts = stream().options
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(
      () => useContentItem('news', 'newsline-7', 'emergency-call-delays', opts),
      { wrapper: Wrapper },
    )
    await waitFor(() => expect(result.current.status).toBe('found'))
    get.mockRejectedValue(new Error('offline'))
    await act(async () => {
      await result.current.query.refetch()
    })
    await waitFor(() => expect(result.current.query.isError).toBe(true))
    expect(result.current.status).toBe('found')
    expect(result.current.item?.id).toBe(MOCK_PUBLISHED_ARTICLE.id)
  })
})

describe('M-2: a frame during an in-flight fetch is not overwritten', () => {
  it('keeps a list retraction that arrives while a refetch is in flight', async () => {
    const row = summary()
    const stale = deferred<AxiosResponse>()
    let calls = 0
    vi.spyOn(api, 'get').mockImplementation(() => {
      calls += 1
      if (calls === 1) return Promise.resolve(page([row]))
      if (calls === 2) return stale.promise
      return Promise.resolve(page([]))
    })
    const { connection, frames, options } = stream()
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(() => useContentList({ channelId: 'news' }, options), {
      wrapper: Wrapper,
    })
    await waitFor(() => expect(result.current.items).toHaveLength(1))

    act(() => {
      void result.current.query.refetch()
    })
    await waitFor(() => expect(calls).toBe(2))
    await act(async () => {
      connection.emit('ContentRetracted', retractedFrame(row))
      frames.tick()
    })
    await act(async () => {
      stale.resolve(page([row]))
    })
    await waitFor(() => expect(calls).toBe(3))
    await waitFor(() => expect(result.current.items).toEqual([]))
  })

  it('keeps the tombstone when revise then retract race an open article read', async () => {
    const stale = deferred<AxiosResponse>()
    let calls = 0
    const tombstone: ChannelContentReadDto = toTombstone(
      MOCK_PUBLISHED_ARTICLE,
      retractedFrame(MOCK_PUBLISHED_ARTICLE),
    )
    vi.spyOn(api, 'get').mockImplementation(() => {
      calls += 1
      if (calls === 1) return Promise.resolve(ok(MOCK_PUBLISHED_ARTICLE))
      if (calls === 2) return stale.promise
      return Promise.resolve(ok(tombstone))
    })
    const { connection, frames, options } = stream()
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(
      () => useContentItem('news', 'newsline-7', 'emergency-call-delays', options),
      { wrapper: Wrapper },
    )
    await waitFor(() => expect(result.current.status).toBe('found'))

    await act(async () => {
      connection.emit('ContentRevised', revisedFrame(MOCK_PUBLISHED_ARTICLE))
      frames.tick()
    })
    await waitFor(() => expect(calls).toBe(2))
    await act(async () => {
      connection.emit('ContentRetracted', retractedFrame(MOCK_PUBLISHED_ARTICLE))
      frames.tick()
    })
    await waitFor(() => expect(result.current.status).toBe('tombstone'))
    await act(async () => {
      stale.resolve(ok(MOCK_PUBLISHED_ARTICLE))
    })
    await waitFor(() => expect(calls).toBe(3))
    await waitFor(() => expect(result.current.status).toBe('tombstone'))
  })
})

describe('M-3: pages are de-duplicated', () => {
  it('keeps the first occurrence of a row repeated across pages', async () => {
    const a = summary()
    const b = summary()
    vi.spyOn(api, 'get').mockImplementation((_url, config) => {
      const cursor = (config?.params as Record<string, unknown> | undefined)?.cursor
      return Promise.resolve(cursor ? page([a, b]) : page([a], 'c1'))
    })
    const opts = stream().options
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(() => useContentList({ channelId: 'news' }, opts), {
      wrapper: Wrapper,
    })
    await waitFor(() => expect(result.current.items).toHaveLength(1))
    await act(async () => {
      await result.current.fetchNextPage()
    })
    await waitFor(() => expect(result.current.items.map(i => i.id)).toEqual([a.id, b.id]))
  })
})

describe('L-2 / L-9: list result shape and 404', () => {
  it('returns the same object across re-renders with nothing changed', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(page([]))
    const opts = stream().options
    const { Wrapper } = makeWrapper()
    const { result, rerender } = renderHook(() => useContentList({ channelId: 'news' }, opts), {
      wrapper: Wrapper,
    })
    await waitFor(() => expect(result.current.status).toBe('ready'))
    const before = result.current
    rerender()
    expect(result.current).toBe(before)
  })

  it('reports a list 404 as not-found, not an error', async () => {
    vi.spyOn(api, 'get').mockRejectedValue(axiosError(404))
    const opts = stream().options
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(
      () => useContentList({ channelId: 'news', outletSlug: 'gone' }, opts),
      { wrapper: Wrapper },
    )
    await waitFor(() => expect(result.current.status).toBe('not-found'))
    expect(result.current.items).toEqual([])
    expect(result.current.query.isError).toBe(false)
  })

  it('reports other list failures as error', async () => {
    vi.spyOn(api, 'get').mockRejectedValue(new Error('boom'))
    const opts = stream().options
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(() => useContentList({ channelId: 'news' }, opts), {
      wrapper: Wrapper,
    })
    await waitFor(() => expect(result.current.status).toBe('error'))
  })
})
