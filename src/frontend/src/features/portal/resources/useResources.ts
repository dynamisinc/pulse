/**
 * features/portal/resources/useResources.ts
 * ---------------------------------------------------------------------------
 * `useResources()` / `useResource(id)`: the shelf's React Query reads
 * (exercise-portal story 15). The exercise id keys the cache only (XC-001).
 *
 * A planner can hide a resource at any time and nothing pushes that here, so
 * the shelf re-reads on every mount, when the tab becomes visible again
 * (React Query's focus signal is `visibilitychange`, so moving between windows
 * that stay visible does not count) and when the connection returns. All three
 * are `'always'`: the app's 60 s `staleTime` would otherwise skip them.
 *
 * A CACHED copy is never shown before the mount's read answers
 * (`isFetchedAfterMount`): it is `loading` until then, or `error` if that read
 * cannot start because the browser is offline (React Query pauses it, and
 * resumes it on reconnect). A failed re-read is `error`, not the old content.
 *
 * World: participant. No UI.
 */

import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import { useExerciseContext } from '@/core/exerciseContext'
import type { PortalResourceDto } from '../contract'
import { fetchResource, fetchResources } from './services/resourcesApi'

export type ResourceReadStatus = 'loading' | 'ready' | 'not-found' | 'error'

export interface UseResourcesResult {
  readonly status: ResourceReadStatus
  /** Set (possibly empty) when `status` is `ready`. */
  readonly resources: readonly PortalResourceDto[]
  readonly retry: () => void
}

export interface UseResourceResult {
  readonly status: ResourceReadStatus
  /** Set when `status` is `ready`. */
  readonly resource: PortalResourceDto | undefined
  readonly retry: () => void
}

function statusOf(query: UseQueryResult<{ readonly status: 'found' | 'not-found' }>): ResourceReadStatus {
  if (!query.isFetchedAfterMount) return query.fetchStatus === 'paused' ? 'error' : 'loading'
  if (query.isError || query.data === undefined) return query.isFetching ? 'loading' : 'error'
  return query.data.status === 'found' ? 'ready' : 'not-found'
}

export function useResources(): UseResourcesResult {
  const { exerciseId } = useExerciseContext()
  const query = useQuery({
    queryKey: ['portal', exerciseId, 'resources', 'shelf'],
    queryFn: ({ signal }) => fetchResources(signal),
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
  })
  const status = statusOf(query)
  return {
    status,
    resources: status === 'ready' && query.data?.status === 'found' ? query.data.resources : [],
    retry: () => void query.refetch(),
  }
}

export function useResource(id: string): UseResourceResult {
  const { exerciseId } = useExerciseContext()
  const query = useQuery({
    queryKey: ['portal', exerciseId, 'resources', 'shelf', id],
    queryFn: ({ signal }) => fetchResource(id, signal),
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
  })
  const status = statusOf(query)
  return {
    status,
    resource: status === 'ready' && query.data?.status === 'found' ? query.data.resource : undefined,
    retry: () => void query.refetch(),
  }
}
