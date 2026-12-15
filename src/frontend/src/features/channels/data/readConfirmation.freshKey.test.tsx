/**
 * An un-memoized query key (a fresh array every render) must not make the confirmation hook start
 * a read per render: after one failed read the hook reports `failed`, it does not loop.
 */

import { act, renderHook, waitFor } from '@testing-library/react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import { makeWrapper } from './dataTestUtils'
import { stampRead, useReadConfirmation } from './readConfirmation'

describe('useReadConfirmation with a key that is a new array every render', () => {
  it('starts exactly one read against a rejecting fetch, then reports failed', async () => {
    const fetcher = vi.fn(() => Promise.reject(new Error('500')))
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(
      () => {
        const queryClient = useQueryClient()
        const queryKey = ['fresh', 'key', 'x'] // a NEW array on every render
        const query = useQuery({
          queryKey,
          queryFn: ({ signal }) => {
            stampRead(queryClient, queryKey, signal, true)
            return fetcher()
          },
          refetchOnMount: 'always',
        })
        const confirmation = useReadConfirmation({ queryClient, queryKey, enabled: true })
        return { ...confirmation, isError: query.isError }
      },
      { wrapper: Wrapper },
    )
    await waitFor(() => expect(result.current.failed).toBe(true))
    // Give any runaway re-read time to show itself.
    await new Promise(resolve => setTimeout(resolve, 150))
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(result.current.confirmed).toBe(false)
    expect(result.current.failed).toBe(true)
  })

  it('an inline needsRead (a new function every render) makes exactly one request, then failed', async () => {
    const fetcher = vi.fn(() => Promise.reject(new Error('500')))
    const { Wrapper } = makeWrapper()
    const key = ['inline', 'needsRead']
    const { result } = renderHook(
      () => {
        const queryClient = useQueryClient()
        useQuery({
          queryKey: key,
          queryFn: ({ signal }) => {
            stampRead(queryClient, key, signal, true)
            return fetcher()
          },
          refetchOnMount: 'always',
        })
        return useReadConfirmation({
          queryClient, queryKey: key, enabled: true, needsRead: () => true,
        })
      },
      { wrapper: Wrapper },
    )
    await waitFor(() => expect(result.current.failed).toBe(true))
    await new Promise(resolve => setTimeout(resolve, 150))
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('flipping enabled off and on after an own failure adds no request; refetch still works', async () => {
    const fetcher = vi.fn(() => Promise.reject(new Error('500')))
    const { Wrapper } = makeWrapper()
    const key = ['flip', 'enabled']
    const { result, rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) => {
        const queryClient = useQueryClient()
        const query = useQuery({
          queryKey: key,
          queryFn: ({ signal }) => {
            stampRead(queryClient, key, signal, true)
            return fetcher()
          },
          refetchOnMount: 'always',
        })
        const confirmation = useReadConfirmation({ queryClient, queryKey: key, enabled })
        return { ...confirmation, refetch: query.refetch }
      },
      { wrapper: Wrapper, initialProps: { enabled: true } },
    )
    await waitFor(() => expect(result.current.failed).toBe(true))
    for (let i = 0; i < 3; i += 1) {
      rerender({ enabled: false })
      rerender({ enabled: true })
    }
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(fetcher).toHaveBeenCalledTimes(1)
    // The user's "Try again" is a refetch, not ensureRead: it is not blocked by the guard.
    await act(async () => {
      await result.current.refetch()
    })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('a key change back to a previously failed key still gets its first read', async () => {
    const fetcher = vi.fn(() => Promise.reject(new Error('500')))
    const { Wrapper } = makeWrapper()
    const { result, rerender } = renderHook(
      ({ id }: { id: string }) => {
        const queryClient = useQueryClient()
        const queryKey = ['back', id]
        useQuery({
          queryKey,
          queryFn: ({ signal }) => {
            stampRead(queryClient, queryKey, signal, true)
            return fetcher()
          },
          refetchOnMount: 'always',
        })
        return useReadConfirmation({ queryClient, queryKey, enabled: true })
      },
      { wrapper: Wrapper, initialProps: { id: 'a' } },
    )
    await waitFor(() => expect(result.current.failed).toBe(true))
    rerender({ id: 'b' })
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(result.current.failed).toBe(true))
    rerender({ id: 'a' })
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3))
    await waitFor(() => expect(result.current.failed).toBe(true))
  })
})
