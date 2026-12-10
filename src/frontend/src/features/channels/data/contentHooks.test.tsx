/**
 * Story 15 ACs "Hooks", "Stream merge", "Retries and offline" and "Isolation":
 * `useOutlets`, `useContentList` (infinite, cursor) and `useContentItem` over the
 * FC-4 routes through the shared axios client, guarded, keyed by exercise, merged
 * with the live stream.
 */

import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { AxiosResponse } from 'axios'
import { useExerciseContext } from '@/core/exerciseContext'
import { HubConnectionState } from '@/core/realtime/connection'
import { api } from '@/core/services/api'
import { MOCK_PUBLISHED_ARTICLE, MOCK_RETRACTED_RELEASE, MOCK_REVISED_WEATHER_PRODUCT } from '../mocks'
import { FakeConnection, axiosError, makeWrapper, manualFrames, retractedFrame, revisedFrame, summary } from './dataTestUtils'
import { toTombstone } from './streamMerge'
import { channelContentKey, contentItemKey, contentListKey, outletsKey } from './queryKeys'
import { useContentItem } from './useContentItem'
import { useContentList } from './useContentList'
import { useOutlets } from './useOutlets'

vi.mock('@/core/exerciseContext', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/exerciseContext')>()
  return { ...actual, useExerciseContext: vi.fn() }
})

beforeEach(() => {
  cachedOptions = null
  ;(useExerciseContext as Mock).mockReturnValue({ exerciseId: 'ex-1', timeZone: 'America/Chicago' })
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** A stream option object created ONCE (the hook needs stable connection / scheduler refs). */
let cachedOptions: ReturnType<typeof streamOptions>['options'] | null = null
function stable() {
  cachedOptions ??= streamOptions().options
  return cachedOptions
}

function streamOptions() {
  const connection = new FakeConnection()
  const frames = manualFrames()
  return {
    connection,
    frames,
    options: { stream: { connection, scheduleFrame: frames.scheduleFrame } },
  }
}

describe('useOutlets', () => {
  it('reads the channel\'s outlets through the shared client, guarded', async () => {
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(() => useOutlets('news'), { wrapper: Wrapper })
    await waitFor(() => expect(result.current.status).toBe('ready'))
    expect(result.current.outlets?.map(o => o.slug)).toEqual(['newsline-7'])
  })

  it('fails closed on a malformed body', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: [{ nope: true }] } as AxiosResponse)
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(() => useOutlets('news'), { wrapper: Wrapper })
    await waitFor(() => expect(result.current.status).toBe('error'))
  })

  it('reports a 404 as not-found status, not an error', async () => {
    vi.spyOn(api, 'get').mockRejectedValue(axiosError(404, { status: 404, title: 'Not Found' }))
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(() => useOutlets('news'), { wrapper: Wrapper })
    await waitFor(() => expect(result.current.status).toBe('not-found'))
    expect(result.current.error).toBeNull()
  })
})

describe('useContentList', () => {
  it('lists published items for a channel and honours the outlet / category / featured filters', async () => {
    const { Wrapper } = makeWrapper()
    const all = renderHook(() => useContentList({ channelId: 'news' }, stable()), { wrapper: Wrapper })
    await waitFor(() => expect(all.result.current.items).toHaveLength(1))
    expect(all.result.current.items[0]?.id).toBe(MOCK_PUBLISHED_ARTICLE.id)

    const none = renderHook(
      () => useContentList({ channelId: 'news', outletSlug: 'newsline-7', category: 'Weather' }, stable()),
      { wrapper: Wrapper },
    )
    await waitFor(() => expect(none.result.current.status).toBe('ready'))
    expect(none.result.current.items).toEqual([])

    const featured = renderHook(
      () => useContentList({ channelId: 'news', featured: true }, stable()),
      { wrapper: Wrapper },
    )
    await waitFor(() => expect(featured.result.current.items).toHaveLength(1))
  })

  it('pages by cursor and never sends an exercise id', async () => {
    const first = summary()
    const second = summary()
    const get = vi.spyOn(api, 'get').mockImplementation((_url, config) => {
      const cursor = (config?.params as Record<string, unknown> | undefined)?.cursor
      const data = cursor === 'c1' ? { items: [second], nextCursor: null } : { items: [first], nextCursor: 'c1' }
      return Promise.resolve({ data } as AxiosResponse)
    })
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(
      () => useContentList({ channelId: 'news', outletSlug: 'newsline-7', limit: 1 }, stable()),
      { wrapper: Wrapper },
    )
    await waitFor(() => expect(result.current.items).toHaveLength(1))
    expect(result.current.hasNextPage).toBe(true)
    await act(async () => {
      await result.current.fetchNextPage()
    })
    await waitFor(() => expect(result.current.items.map(i => i.id)).toEqual([first.id, second.id]))
    expect(result.current.hasNextPage).toBe(false)

    expect(get).toHaveBeenCalledTimes(2)
    for (const [url, config] of get.mock.calls) {
      expect(url).toBe('/channels/news/content')
      expect(JSON.stringify([url, config?.params, config?.headers])).not.toMatch(/ex-1|exerciseId/)
    }
    expect(get.mock.calls[0]?.[1]?.params).toEqual({ outlet: 'newsline-7', limit: 1 })
    expect(get.mock.calls[1]?.[1]?.params).toEqual({ outlet: 'newsline-7', limit: 1, cursor: 'c1' })
  })

  it('merges stream frames into the cached pages without refetching', async () => {
    const existing = summary({ publishedScenarioTime: '2026-12-02T10:00:00Z' })
    const get = vi.spyOn(api, 'get').mockResolvedValue({
      data: { items: [existing], nextCursor: null },
    } as AxiosResponse)
    const { connection, frames, options } = streamOptions()
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(() => useContentList({ channelId: 'news' }, options), { wrapper: Wrapper })
    await waitFor(() => expect(result.current.items).toHaveLength(1))
    expect(get).toHaveBeenCalledTimes(1)

    const added = summary({ publishedScenarioTime: '2026-12-02T15:00:00Z' })
    act(() => {
      connection.emit('ContentPublished', added)
      frames.tick()
    })
    await waitFor(() =>
      expect(result.current.items.map(i => i.id)).toEqual([added.id, existing.id]),
    )
    expect(result.current.stream.newItemCount).toBe(1)

    act(() => {
      connection.emit('ContentRevised', revisedFrame(existing))
      frames.tick()
    })
    await waitFor(() => expect(result.current.items[1]?.headline).toBe('Rewritten headline'))

    act(() => {
      connection.emit('ContentRetracted', retractedFrame(added))
      frames.tick()
    })
    await waitFor(() => expect(result.current.items.map(i => i.id)).toEqual([existing.id]))
    expect(get).toHaveBeenCalledTimes(1)
  })

  it('drops frames for another channel', async () => {
    const { connection, frames, options } = streamOptions()
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(() => useContentList({ channelId: 'news' }, options), { wrapper: Wrapper })
    await waitFor(() => expect(result.current.items).toHaveLength(1))
    act(() => {
      connection.emit('ContentPublished', summary({ channelId: 'press' }))
      frames.tick()
    })
    expect(result.current.items).toHaveLength(1)
  })

  it('refetches after the connection returns from a gap', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue({ data: { items: [], nextCursor: null } } as AxiosResponse)
    const { connection, options } = streamOptions()
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(() => useContentList({ channelId: 'news' }, options), { wrapper: Wrapper })
    await waitFor(() => expect(result.current.status).toBe('ready'))
    expect(get).toHaveBeenCalledTimes(1)
    act(() => connection.setState(HubConnectionState.Reconnecting))
    act(() => connection.setState(HubConnectionState.Connected))
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2))
  })
})

describe('useContentItem', () => {
  it('reads a published item by permalink', async () => {
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(
      () => useContentItem('news', 'newsline-7', 'emergency-call-delays', stable()),
      { wrapper: Wrapper },
    )
    expect(result.current.status).toBe('loading')
    await waitFor(() => expect(result.current.status).toBe('found'))
    expect(result.current.item?.headline).toBe(MOCK_PUBLISHED_ARTICLE.headline)
  })

  it('returns a tombstone status for a retracted item', async () => {
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(
      () => useContentItem('press', 'wire-room', 'shelter-locations-update', stable()),
      { wrapper: Wrapper },
    )
    await waitFor(() => expect(result.current.status).toBe('tombstone'))
    expect(result.current.tombstone?.id).toBe(MOCK_RETRACTED_RELEASE.id)
    expect(result.current.item).toBeUndefined()
  })

  it('reports a 404 as not-found status, with no thrown error and no query error', async () => {
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(
      () => useContentItem('news', 'newsline-7', 'no-such-story', stable()),
      { wrapper: Wrapper },
    )
    await waitFor(() => expect(result.current.status).toBe('not-found'))
    expect(result.current.error).toBeNull()
  })

  it('reports other failures as error status', async () => {
    vi.spyOn(api, 'get').mockRejectedValue(new Error('network down'))
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(
      () => useContentItem('news', 'newsline-7', 'x', stable()),
      { wrapper: Wrapper },
    )
    await waitFor(() => expect(result.current.status).toBe('error'))
  })

  it('fails closed on a malformed body', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: { id: 'x' } } as AxiosResponse)
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(
      () => useContentItem('news', 'newsline-7', 'x', stable()),
      { wrapper: Wrapper },
    )
    await waitFor(() => expect(result.current.status).toBe('error'))
  })

  it('swaps an open article to its tombstone in place on ContentRetracted, then revalidates', async () => {
    const frame = retractedFrame(MOCK_PUBLISHED_ARTICLE)
    const tombstone = toTombstone(MOCK_PUBLISHED_ARTICLE, frame)
    let calls = 0
    const get = vi.spyOn(api, 'get').mockImplementation(() => {
      calls += 1
      const data = calls === 1 ? MOCK_PUBLISHED_ARTICLE : tombstone
      return Promise.resolve({ data } as AxiosResponse)
    })
    const { connection, frames, options } = streamOptions()
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(
      () => useContentItem('news', 'newsline-7', 'emergency-call-delays', options),
      { wrapper: Wrapper },
    )
    await waitFor(() => expect(result.current.status).toBe('found'))
    const reads = get.mock.calls.length
    act(() => {
      connection.emit('ContentRetracted', retractedFrame(MOCK_PUBLISHED_ARTICLE))
      frames.tick()
    })
    await waitFor(() => expect(result.current.status).toBe('tombstone'))
    expect(result.current.tombstone?.retractedScenarioTime).toBe('2026-12-02T16:00:00Z')
    await waitFor(() => expect(get.mock.calls.length).toBe(reads + 1))
    expect(result.current.status).toBe('tombstone')
  })

  it('refetches the body on ContentRevised', async () => {
    const get = vi.spyOn(api, 'get')
    const { connection, frames, options } = streamOptions()
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(
      () => useContentItem('weather', 'weather-desk', 'tornado-warning-1', options),
      { wrapper: Wrapper },
    )
    await waitFor(() => expect(result.current.status).toBe('found'))
    const reads = get.mock.calls.length
    act(() => {
      connection.emit('ContentRevised', revisedFrame(MOCK_REVISED_WEATHER_PRODUCT))
      frames.tick()
    })
    await waitFor(() => expect(get.mock.calls.length).toBe(reads + 1))
  })

  it('ignores frames for other permalinks', async () => {
    const get = vi.spyOn(api, 'get')
    const { connection, frames, options } = streamOptions()
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(
      () => useContentItem('news', 'newsline-7', 'emergency-call-delays', options),
      { wrapper: Wrapper },
    )
    await waitFor(() => expect(result.current.status).toBe('found'))
    const reads = get.mock.calls.length
    const other = summary()
    act(() => {
      connection.emit('ContentRevised', revisedFrame(other))
      connection.emit('ContentRetracted', retractedFrame(other))
      frames.tick()
    })
    expect(result.current.status).toBe('found')
    expect(get.mock.calls.length).toBe(reads)
  })

  it('never builds a URL carrying the exercise id', async () => {
    const get = vi.spyOn(api, 'get')
    const { Wrapper } = makeWrapper()
    renderHook(() => useContentItem('news', 'newsline-7', 'emergency-call-delays', stable()), {
      wrapper: Wrapper,
    })
    renderHook(() => useOutlets('news'), { wrapper: Wrapper })
    await waitFor(() => expect(get.mock.calls.length).toBe(2))
    for (const [url, config] of get.mock.calls) {
      expect(JSON.stringify([url, config?.params])).not.toMatch(/ex-1|exerciseId/)
    }
  })
})

describe('exercise-scoped keys', () => {
  it('carry the exercise id as a key only, so another exercise never shares an entry', () => {
    expect(outletsKey('ex-1', 'news')).not.toEqual(outletsKey('ex-2', 'news'))
    expect(contentListKey('ex-1', 'news', {})).not.toEqual(contentListKey('ex-2', 'news', {}))
    expect(contentItemKey('ex-1', 'news', 'o', 's')).not.toEqual(contentItemKey('ex-2', 'news', 'o', 's'))
    expect(channelContentKey('ex-1', 'news')).toEqual(['channels', 'ex-1', 'news', 'content'])
    expect(contentListKey('ex-1', 'news', { featured: undefined })).toEqual(contentListKey('ex-1', 'news', {}))
  })

  it('keeps one exercise\'s cache out of another\'s hook', async () => {
    const { Wrapper } = makeWrapper()
    const { result, rerender } = renderHook(() => useOutlets('news'), { wrapper: Wrapper })
    await waitFor(() => expect(result.current.outlets).toBeDefined())
    const get = vi.spyOn(api, 'get')
    ;(useExerciseContext as Mock).mockReturnValue({ exerciseId: 'ex-2', timeZone: 'America/Chicago' })
    rerender()
    expect(result.current.outlets).toBeUndefined()
    await waitFor(() => expect(get).toHaveBeenCalled())
  })
})
