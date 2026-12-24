/**
 * features/social/hooks/usePostPages.test.ts
 * ---------------------------------------------------------------------------
 * The paging hook behind the feed, hashtags, search and two profile tabs (feeds-discovery/08,
 * #345): cursor, end of list, failure and retry, and answers that arrive too late.
 */
import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { Post } from '@/features/social'
import type { PostPageRequest } from '../services/postPaging'
import { usePostPages, type FetchPostPage } from './usePostPages'

function post(id: string, scenarioTime = '2033-09-04T12:00:00Z'): Post {
  return {
    id,
    exerciseId: 'ex-1',
    authorPersonaId: 'p-1',
    actingHumanId: 'h-1',
    text: id,
    counts: { reply: 0, repost: 0, like: 0 },
    createdWallClock: '2026-07-01T00:00:00.000Z',
    scenarioTime,
    origin: 'controller-as-persona',
  }
}

/** A fetch the test answers by hand, one call at a time. */
function manualFetch() {
  const calls: Array<{
    page: PostPageRequest
    resolve: (posts: Post[]) => void
    reject: (error: Error) => void
  }> = []
  const fetchPage: FetchPostPage = page =>
    new Promise((resolve, reject) => { calls.push({ page, resolve, reject }) })
  const call = (index: number) => {
    const found = calls[index]
    if (found === undefined) throw new Error(`no call ${index}, only ${calls.length}`)
    return found
  }
  return { fetchPage, calls, call }
}

const ids = (pages: readonly (readonly Post[])[]) => pages.map(page => page.map(p => p.id))

describe('usePostPages', () => {
  it('reads a small first page, then follows the last post of each page to the end', async () => {
    const { fetchPage, calls, call } = manualFetch()
    const { result } = renderHook(() => usePostPages(fetchPage, 2))
    expect(result.current.loading).toBe(true)
    expect(call(0).page).toEqual({ take: 2 })

    await act(async () => call(0).resolve([post('d'), post('c')]))
    expect(result.current).toMatchObject({ loading: false, hasMore: true })

    act(() => result.current.loadMore())
    expect(call(1).page).toEqual({ take: 2, before: '2033-09-04T12:00:00Z', beforeId: 'c' })
    expect(result.current.loadingMore).toBe(true)
    await act(async () => call(1).resolve([post('b')]))

    expect(ids(result.current.pages)).toEqual([['d', 'c'], ['b']])
    expect(result.current).toMatchObject({ hasMore: false, loadingMore: false })
    act(() => result.current.loadMore())
    expect(calls).toHaveLength(2)
  })

  it('asks once however often the button is pressed', async () => {
    const { fetchPage, calls, call } = manualFetch()
    const { result } = renderHook(() => usePostPages(fetchPage, 1))
    await act(async () => call(0).resolve([post('b')]))
    act(() => { result.current.loadMore(); result.current.loadMore() })
    expect(calls).toHaveLength(2)
  })

  it('keeps what is loaded when an older page fails, and retries the same page', async () => {
    const { fetchPage, call } = manualFetch()
    const { result } = renderHook(() => usePostPages(fetchPage, 1))
    await act(async () => call(0).resolve([post('b')]))
    act(() => result.current.loadMore())
    await act(async () => call(1).reject(new Error('boom')))
    expect(result.current).toMatchObject({ loadMoreFailed: true, hasMore: true, error: undefined })
    expect(ids(result.current.pages)).toEqual([['b']])

    act(() => result.current.loadMore())
    expect(call(2).page).toEqual(call(1).page)
    await act(async () => call(2).resolve([post('a')]))
    expect(ids(result.current.pages)).toEqual([['b'], ['a']])
    expect(result.current.loadMoreFailed).toBe(false)
  })

  it('reports a failed first page', async () => {
    const { fetchPage, call } = manualFetch()
    const { result } = renderHook(() => usePostPages(fetchPage, 1))
    await act(async () => call(0).reject(new Error('boom')))
    expect(result.current.loading).toBe(false)
    expect(result.current.error).toBeInstanceOf(Error)
  })

  it('refresh replaces every page and voids an older page still in flight', async () => {
    const { fetchPage, call } = manualFetch()
    const { result } = renderHook(() => usePostPages(fetchPage, 1))
    await act(async () => call(0).resolve([post('b')]))
    act(() => result.current.loadMore())

    let landed: readonly Post[] | undefined
    act(() => { void result.current.refresh(true).then(fresh => { landed = fresh?.page }) })
    expect(result.current.loadingMore).toBe(false)
    await act(async () => call(2).resolve([post('z')]))
    await act(async () => call(1).resolve([post('a')]))

    expect(landed?.map(p => p.id)).toEqual(['z'])
    expect(ids(result.current.pages)).toEqual([['z']])
    act(() => result.current.loadMore())
    expect(call(3).page.beforeId).toBe('z')
  })

  it('refresh keeps what is held only when asked to and the fresh page reaches it', async () => {
    const { fetchPage, call } = manualFetch()
    const { result } = renderHook(() => usePostPages(fetchPage, 2))
    await act(async () => call(0).resolve([post('d'), post('c')]))
    act(() => { void result.current.refresh(true) })
    await act(async () => call(1).resolve([post('e'), post('d')]))
    expect(ids(result.current.pages)).toEqual([['e', 'd'], ['d', 'c']])
    act(() => result.current.loadMore())
    expect(call(2).page.beforeId).toBe('c')

    act(() => { void result.current.refresh() })
    await act(async () => call(3).resolve([post('e'), post('d')]))
    expect(ids(result.current.pages)).toEqual([['e', 'd']])
  })

  it('an older page asked for during a refresh that keeps pages can be asked for again', async () => {
    const { fetchPage, call } = manualFetch()
    const { result } = renderHook(() => usePostPages(fetchPage, 1))
    await act(async () => call(0).resolve([post('b')]))
    act(() => { void result.current.refresh(true) })
    act(() => result.current.loadMore())
    await act(async () => call(1).resolve([post('b')]))
    await act(async () => call(2).resolve([post('a')]))
    expect(result.current).toMatchObject({ loadingMore: false, hasMore: true, newestPages: 2 })

    act(() => result.current.loadMore())
    await act(async () => call(3).resolve([post('a')]))
    expect(ids(result.current.pages)).toEqual([['b'], ['b'], ['a']])
  })

  it('a failed refresh rejects and changes nothing', async () => {
    const { fetchPage, call } = manualFetch()
    const { result } = renderHook(() => usePostPages(fetchPage, 1))
    await act(async () => call(0).resolve([post('b')]))
    const failed = vi.fn()
    act(() => { result.current.refresh().catch(failed) })
    await act(async () => call(1).reject(new Error('boom')))
    expect(failed).toHaveBeenCalled()
    expect(ids(result.current.pages)).toEqual([['b']])
    expect(result.current).toMatchObject({ error: undefined, hasMore: true })
  })

  it('drops the old posts at once when the source changes, and ignores its late answers', async () => {
    const first = manualFetch()
    const second = manualFetch()
    const { result, rerender } = renderHook(
      ({ fetchPage }) => usePostPages(fetchPage, 1),
      { initialProps: { fetchPage: first.fetchPage } },
    )
    await act(async () => first.call(0).resolve([post('b')]))
    act(() => result.current.loadMore())
    rerender({ fetchPage: second.fetchPage })
    expect(result.current).toMatchObject({ pages: [], loading: true, hasMore: false })

    await act(async () => first.call(1).resolve([post('a')]))
    expect(result.current.pages).toEqual([])
    await act(async () => second.call(0).resolve([post('y')]))
    expect(ids(result.current.pages)).toEqual([['y']])
  })

  it('waits until enabled, and reads again on each return with the old list still shown', async () => {
    const { fetchPage, calls, call } = manualFetch()
    const { result, rerender } = renderHook(
      ({ enabled }) => usePostPages(fetchPage, 1, enabled),
      { initialProps: { enabled: false } },
    )
    expect(calls).toHaveLength(0)
    rerender({ enabled: true })
    await act(async () => call(0).resolve([post('b')]))
    rerender({ enabled: false })
    rerender({ enabled: true })
    expect(calls).toHaveLength(2)
    expect(ids(result.current.pages)).toEqual([['b']])
    expect(result.current.loading).toBe(false)
    await act(async () => call(1).resolve([post('c')]))
    await waitFor(() => expect(ids(result.current.pages)).toEqual([['c']]))
  })
})
