/**
 * An un-memoized query key (a fresh array every render) must not make the confirmation hook start
 * a read per render: after one failed read the hook reports `failed`, it does not loop.
 */

import { renderHook, waitFor } from '@testing-library/react'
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
        const keyId = JSON.stringify(queryKey)
        const query = useQuery({
          queryKey,
          queryFn: ({ signal }) => {
            stampRead(queryClient, queryKey, signal, true)
            return fetcher()
          },
          refetchOnMount: 'always',
        })
        const confirmation = useReadConfirmation({ queryClient, queryKey, keyId, enabled: true })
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
})
