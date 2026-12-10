/**
 * Final-round fixes: server truth wins after a resync gap (M-2), the refetch scheduler never
 * misses a request that arrives during its follow-up or after a "Load more" took over (L-1), and
 * it stays idle while the tab is hidden (L-3).
 */

import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { AxiosResponse } from 'axios'
import { useExerciseContext } from '@/core/exerciseContext'
import { HubConnectionState } from '@/core/realtime/connection'
import { api } from '@/core/services/api'
import type { ChannelContentSummaryDto } from '../contract'
import { MOCK_PUBLISHED_ARTICLE } from '../mocks'
import { createRefetchScheduler } from './cacheWrite'
import {
  FakeConnection,
  deferred,
  makeWrapper,
  manualFrames,
  retractedFrame,
  summary,
} from './dataTestUtils'
import { toTombstone } from './streamMerge'
import { useContentItem } from './useContentItem'
import { useContentList } from './useContentList'

vi.mock('@/core/exerciseContext', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/exerciseContext')>()
  return { ...actual, useExerciseContext: vi.fn() }
})

let visibility: 'visible' | 'hidden' = 'visible'

beforeEach(() => {
  visibility = 'visible'
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
  ;(useExerciseContext as Mock).mockReturnValue({ exerciseId: 'ex-1', timeZone: 'America/Chicago' })
})

afterEach(() => {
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

function inOutlet(slug: string) {
  return summary({
    channelId: 'press',
    outlet: { id: `o-${slug}`, channelId: 'press', slug, name: slug, skinKey: 'wire' },
  })
}

describe('M-2: server truth wins after a resync', () => {
  it('shows a list row restored on the server while the hub was disconnected', async () => {
    const row = summary()
    const other = summary()
    const get = vi.spyOn(api, 'get').mockResolvedValue(page([row, other]))
    const s = stream()
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(() => useContentList({ channelId: 'news' }, s.options), {
      wrapper: Wrapper,
    })
    await waitFor(() => expect(result.current.items).toHaveLength(2))
    act(() => {
      s.connection.emit('ContentRetracted', retractedFrame(row))
      s.frames.tick()
    })
    expect(result.current.items.map(i => i.id)).toEqual([other.id])
    // The restore happens on the server while the connection is down; no frame is received.
    get.mockResolvedValue(page([row, other]))
    act(() => s.connection.setState(HubConnectionState.Reconnecting))
    act(() => s.connection.setState(HubConnectionState.Connected))
    await waitFor(() => expect(result.current.items.map(i => i.id)).toEqual([row.id, other.id]))
  })

  it('shows an article restored on the server while the hub was disconnected', async () => {
    const frame = retractedFrame(MOCK_PUBLISHED_ARTICLE)
    const get = vi.spyOn(api, 'get').mockResolvedValue(ok(MOCK_PUBLISHED_ARTICLE))
    const s = stream()
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(
      () => useContentItem('news', 'newsline-7', 'emergency-call-delays', s.options),
      { wrapper: Wrapper },
    )
    await waitFor(() => expect(result.current.status).toBe('found'))
    get.mockResolvedValue(ok(toTombstone(MOCK_PUBLISHED_ARTICLE, frame)))
    act(() => {
      s.connection.emit('ContentRetracted', frame)
      s.frames.tick()
    })
    await waitFor(() => expect(result.current.status).toBe('tombstone'))
    get.mockResolvedValue(ok(MOCK_PUBLISHED_ARTICLE))
    act(() => s.connection.setState(HubConnectionState.Reconnecting))
    act(() => s.connection.setState(HubConnectionState.Connected))
    await waitFor(() => expect(result.current.status).toBe('found'))
  })

  it('does not re-apply an old retraction after an A -> B -> A key flip in one mount', async () => {
    const row = summary({ category: 'A' })
    const get = vi.spyOn(api, 'get').mockImplementation((_url, config) => {
      const category = (config?.params as Record<string, unknown> | undefined)?.category
      return Promise.resolve(page(category === 'A' ? [row] : []))
    })
    const s = stream()
    const { Wrapper } = makeWrapper()
    const { result, rerender } = renderHook(
      ({ category }: { category: string }) =>
        useContentList({ channelId: 'news', category }, s.options),
      { wrapper: Wrapper, initialProps: { category: 'A' } },
    )
    await waitFor(() => expect(result.current.items).toHaveLength(1))
    act(() => {
      s.connection.emit('ContentRetracted', retractedFrame(row))
      s.frames.tick()
    })
    expect(result.current.items).toEqual([])
    rerender({ category: 'B' })
    await waitFor(() => expect(result.current.status).toBe('ready'))
    rerender({ category: 'A' })
    await waitFor(() => expect(result.current.status).toBe('ready'))
    get.mockResolvedValue(page([row])) // restored on the server meanwhile
    await act(async () => {
      await result.current.refetch()
    })
    await waitFor(() => expect(result.current.items.map(i => i.id)).toEqual([row.id]))
  })
})

describe('L-1: a refetch always starts after the last request', () => {
  it('runs once more when a request arrives during the follow-up refetch', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const calls: ReturnType<typeof deferred<number>>[] = []
    const observer = new QueryObserver(queryClient, {
      queryKey: ['k'],
      queryFn: () => {
        const call = deferred<number>()
        calls.push(call)
        return call.promise
      },
    })
    const unsubscribe = observer.subscribe(() => undefined)
    const scheduler = createRefetchScheduler(queryClient, ['k'], 2000)
    expect(calls).toHaveLength(1) // the mount read, in flight
    scheduler.refetchAfterSettle() // joins it, then refetches
    calls[0]?.resolve(1)
    await vi.waitFor(() => expect(calls).toHaveLength(2)) // the follow-up refetch, in flight
    scheduler.refetchAfterSettle() // a frame arrives DURING the follow-up
    calls[1]?.resolve(2)
    await vi.waitFor(() => expect(calls).toHaveLength(3)) // one more starts AFTER it
    calls[2]?.resolve(3)
    scheduler.dispose()
    unsubscribe()
  })

  it('still refetches after a "Load more" cancels a background refetch', async () => {
    const [a, b, c] = [inOutlet('wire-room'), inOutlet('wire-room'), inOutlet('wire-room')]
    const rows = [a, b, c]
    const log: (string | undefined)[] = []
    let hold: ReturnType<typeof deferred<AxiosResponse>> | null = null
    vi.spyOn(api, 'get').mockImplementation((_url, config) => {
      const cursor = (config?.params as Record<string, unknown> | undefined)?.cursor
      log.push(typeof cursor === 'string' ? cursor : undefined)
      if (cursor === undefined && hold) return hold.promise
      const index = typeof cursor === 'string' ? Number(cursor.slice(1)) : 0
      return Promise.resolve(page([rows[index] as ChannelContentSummaryDto], index < 2 ? `c${index + 1}` : null))
    })
    const s = stream()
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(
      () => useContentList({ channelId: 'press', outletSlug: 'wire-room', limit: 1 }, s.options),
      { wrapper: Wrapper },
    )
    await waitFor(() => expect(result.current.items).toHaveLength(1))
    await act(async () => {
      await result.current.fetchNextPage()
    })
    await waitFor(() => expect(result.current.items).toHaveLength(2))

    // A frame starts a background refetch of the 2 loaded pages (held in flight) ...
    hold = deferred<AxiosResponse>()
    const before = log.length
    act(() => {
      s.connection.emit('ContentPublished', inOutlet('org-newsroom'))
      s.frames.tick()
    })
    await waitFor(() => expect(log.length).toBe(before + 1))
    // ... and the reader's "Load more" (cancelRefetch: true) takes over.
    hold = null
    await act(async () => {
      await result.current.fetchNextPage()
    })
    await waitFor(() => expect(result.current.items.map(i => i.id)).toEqual([a.id, b.id, c.id]))
    // A refetch still follows (a request without a cursor starts after the Load more).
    await waitFor(() => expect(log.slice(before + 2).includes(undefined)).toBe(true))
  })
})

describe('L-3: no refetch while the tab is hidden', () => {
  it('owes one refetch while hidden, applies writes at once, and runs it when visible', async () => {
    const row = inOutlet('wire-room')
    const get = vi.spyOn(api, 'get').mockResolvedValue(page([row]))
    const s = stream()
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(
      () => useContentList({ channelId: 'press', outletSlug: 'wire-room' }, s.options),
      { wrapper: Wrapper },
    )
    await waitFor(() => expect(result.current.items).toHaveLength(1))
    const baseline = get.mock.calls.length
    visibility = 'hidden'
    act(() => {
      for (let i = 0; i < 5; i += 1) s.connection.emit('ContentPublished', inOutlet('org-newsroom'))
      s.connection.emit('ContentRetracted', retractedFrame(row))
      s.frames.tick()
    })
    expect(get.mock.calls.length).toBe(baseline) // no refetch while hidden ...
    expect(result.current.items).toEqual([]) // ... but the retraction applied at once
    visibility = 'visible'
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    // Exactly one, once visible.
    await waitFor(() => expect(get.mock.calls.length).toBe(baseline + 1))
  })

  it('removes its visibility listener on unmount', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue(page([]))
    const s = stream()
    const { Wrapper } = makeWrapper()
    const { result, unmount } = renderHook(
      () => useContentList({ channelId: 'press', outletSlug: 'wire-room' }, s.options),
      { wrapper: Wrapper },
    )
    await waitFor(() => expect(result.current.status).toBe('ready'))
    visibility = 'hidden'
    act(() => {
      s.connection.emit('ContentPublished', inOutlet('org-newsroom'))
      s.frames.tick()
    })
    unmount()
    const baseline = get.mock.calls.length
    visibility = 'visible'
    document.dispatchEvent(new Event('visibilitychange'))
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(get.mock.calls.length).toBe(baseline)
  })
})
