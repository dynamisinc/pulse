/**
 * features/press/wire/useDraftReleases.ts
 * ---------------------------------------------------------------------------
 * The author's never-submitted drafts (press fault F3): `GET /api/press/releases?state=draft`
 * (story 04). The server scopes the list to the orgs this human may release as (org-mates'
 * drafts included) and answers 403 to anyone else; the client filters by state and org again.
 *
 * The query runs ONLY when "New release" shows: the person may release as some org
 * (`useReleaseOrgs` is `ready`) and may write (`useCanWrite`: not after EndEx, not read-only).
 * Everyone else never sends it and gets `hidden`. A refusal (403 / 404: the grant went away) is
 * `hidden` too, with no retry. Read again on every mount, so the wire is fresh after leaving
 * the composer. A failure being retried is `loading` again, so a second failure is said again.
 * Keyed by exercise (XC-001), never sent.
 *
 * World: participant (data only). No UI.
 */

import { useQuery } from '@tanstack/react-query'
import { api } from '@/core/services/api'
import { useExerciseContext } from '@/core/exerciseContext'
import { useCanWrite } from '@/features/participant-shell/writeGate'
import type { ReleaseAuthorDto, ReleaseOrgDto } from '../contract'
import { PressApiError, PressContractError, readReleaseAuthorDto, statusOf, useReleaseOrgs } from '../data'
import { pressRootKey } from '../data/pressKeys'
import { withPressMock } from '../mocks'

export const draftReleasesKey = (exerciseId: string) =>
  [...pressRootKey(exerciseId), 'drafts'] as const

export async function fetchDraftReleases(
  signal?: AbortSignal,
): Promise<readonly ReleaseAuthorDto[]> {
  try {
    const { data } = await api.get<unknown>(
      '/press/releases',
      withPressMock({ params: { state: 'draft' }, ...(signal ? { signal } : {}) }),
    )
    if (!Array.isArray(data)) throw new PressContractError('release list')
    return data.map(readReleaseAuthorDto)
  } catch (error) {
    if (error instanceof PressApiError) throw error
    throw new PressApiError('Your drafts could not be loaded.', statusOf(error))
  }
}

/** What the page's one polite region says while the drafts failed to load (F3 review S-004). */
export const DRAFTS_FAILED_SAID = 'Your drafts did not load.'

const isDenied = (error: unknown) =>
  error instanceof PressApiError && [401, 403, 404].includes(error.status ?? 0)

export interface DraftReleasesState {
  /** `hidden`: not an author right now (no request is made). */
  readonly status: 'hidden' | 'loading' | 'ready' | 'error'
  /** The drafts of orgs this person may release as, as the server ordered them (newest first). */
  readonly drafts: readonly ReleaseAuthorDto[]
  readonly orgs: readonly ReleaseOrgDto[]
  readonly refetch: () => Promise<unknown>
}

export function useDraftReleases(): DraftReleasesState {
  const { exerciseId } = useExerciseContext()
  const canWrite = useCanWrite()
  const membership = useReleaseOrgs()
  const author = canWrite && membership.status === 'ready'
  const query = useQuery({
    queryKey: draftReleasesKey(exerciseId),
    queryFn: ({ signal }) => fetchDraftReleases(signal),
    enabled: author,
    refetchOnMount: 'always',
    retry: (count, error) => count < 2 && !isDenied(error),
  })
  const mine = new Set(membership.orgs.map(o => o.personaId))
  const drafts = author
    ? (query.data ?? []).filter(r => r.state === 'draft' && mine.has(r.orgPersonaId))
    : []
  let status: DraftReleasesState['status'] = 'loading'
  if (!author || (query.isError && isDenied(query.error))) status = 'hidden'
  else if (query.data !== undefined) status = 'ready'
  else if (query.isError && !query.isFetching) status = 'error'
  return { status, drafts, orgs: membership.orgs, refetch: query.refetch }
}
