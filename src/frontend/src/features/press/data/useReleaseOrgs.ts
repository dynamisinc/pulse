/**
 * features/press/data/useReleaseOrgs.ts
 * ---------------------------------------------------------------------------
 * `useReleaseOrgs()`: the orgs the signed-in human may release as
 * (`GET /api/press/orgs`, PRS-001), keyed by exercise, guarded.
 *
 * STATUS, NOT EXCEPTIONS. `loading` | `ready` (`orgs` non-empty) | `none` (the
 * resolver returned no orgs, or answered 403 / 404: this human is not a PIO, so
 * the composer is replaced by the read-only state) | `error` (only when there is
 * nothing to show; a retry is offered).
 *
 * World: participant (data only). No UI.
 */

import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useExerciseContext } from '@/core/exerciseContext'
import type { ReleaseOrgDto } from '../contract'
import { fetchReleaseOrgs } from './pressApi'
import { PressApiError } from './pressErrors'
import { pressOrgsKey } from './pressKeys'

export type ReleaseOrgsStatus = 'loading' | 'ready' | 'none' | 'error'

export interface UseReleaseOrgsResult {
  readonly status: ReleaseOrgsStatus
  /** Set when `status` is `ready`. */
  readonly orgs: readonly ReleaseOrgDto[]
  readonly refetch: () => Promise<unknown>
}

const NOT_ALLOWED = new Set([401, 403, 404])

function isNotAllowed(error: unknown): boolean {
  return error instanceof PressApiError && error.status !== null && NOT_ALLOWED.has(error.status)
}

export function useReleaseOrgs(): UseReleaseOrgsResult {
  const { exerciseId } = useExerciseContext()
  const query = useQuery({
    queryKey: pressOrgsKey(exerciseId),
    queryFn: ({ signal }) => fetchReleaseOrgs(signal),
    retry: (count, error) =>
      count < 2 && !isNotAllowed(error),
  })
  const { data, error, isError, refetch } = query
  return useMemo(() => {
    let status: ReleaseOrgsStatus = 'loading'
    if (data !== undefined) status = data.length > 0 ? 'ready' : 'none'
    else if (isError) {
      status = isNotAllowed(error)
        ? 'none'
        : 'error'
    }
    return { status, orgs: data ?? [], refetch }
  }, [data, error, isError, refetch])
}
