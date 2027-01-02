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
 * `hidden` too, with no retry. A failure being retried is `loading` again, so a second failure
 * is said again. Keyed by exercise (XC-001), never sent.
 *
 * FRESHNESS, as the wire list itself (`useContentList`): the list is read again on every mount,
 * and the CACHED rows are not shown meanwhile. Until a read that landed after this mount has
 * SUCCEEDED the hook is `loading`, or `error` if that read failed. Once confirmed, the rows stay
 * through background reads, failed ones included. A write in this tab that moves a release out
 * of draft (`data/draftCache`) drops its row from the cache at once.
 *
 * The confirmation is keyed by exercise AND authorship: when someone becomes an author after
 * mount (their orgs arrive, or come back), confirmation starts over, and `staleTime: 0` makes
 * enabling the query always read, even while the app's default (60 s) would call the cache
 * fresh. Without both, the section could wait on `loading` forever, or show rows cached before.
 *
 * Newest SAVE first (`savedScenarioTime`, else `updatedScenarioTime`; a draft with neither goes
 * last, in the server's order).
 *
 * World: participant (data only). No UI.
 */

import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '@/core/services/api'
import { useExerciseContext } from '@/core/exerciseContext'
import { useCanWrite } from '@/features/participant-shell/writeGate'
import type { ReleaseAuthorDto, ReleaseOrgDto } from '../contract'
import {
  PressApiError,
  PressContractError,
  pressDraftsKey,
  readReleaseAuthorDto,
  statusOf,
  useReleaseOrgs,
} from '../data'
import { withPressMock } from '../mocks'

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

/** The instant a draft was last saved, for ordering; -Infinity when it has none. */
function savedAt(release: ReleaseAuthorDto): number {
  const parsed = Date.parse(release.savedScenarioTime ?? release.updatedScenarioTime ?? '')
  return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed
}

/** Newest save first; equal (or missing) times keep the server's order (a stable sort). */
export function newestSavedFirst(
  releases: readonly ReleaseAuthorDto[],
): readonly ReleaseAuthorDto[] {
  return [...releases].sort((a, b) => {
    const [x, y] = [savedAt(a), savedAt(b)]
    return x === y ? 0 : y > x ? 1 : -1
  })
}

export interface DraftReleasesState {
  /** `hidden`: not an author right now (no request is made). */
  readonly status: 'hidden' | 'loading' | 'ready' | 'error'
  /** The drafts of orgs this person may release as, newest save first. */
  readonly drafts: readonly ReleaseAuthorDto[]
  readonly orgs: readonly ReleaseOrgDto[]
  readonly refetch: () => Promise<unknown>
}

export function useDraftReleases(): DraftReleasesState {
  const { exerciseId } = useExerciseContext()
  const canWrite = useCanWrite()
  const membership = useReleaseOrgs()
  const author = canWrite && membership.status === 'ready'
  const queryClient = useQueryClient()
  const queryKey = pressDraftsKey(exerciseId)
  // Every field used below is read here, up front: React Query re-renders only for fields read,
  // and the gate needs a re-render when a read lands even while it shows no rows.
  const { data, isSuccess, isError, isFetching, error, refetch } = useQuery({
    queryKey,
    queryFn: ({ signal }) => fetchDraftReleases(signal),
    enabled: author,
    refetchOnMount: 'always',
    // Enabling the query later (the orgs arrived) always reads, whatever the app default.
    staleTime: 0,
    retry: (count, error) => count < 2 && !isDenied(error),
  })

  // The freshness gate. It starts (again) on mount and whenever the exercise or authorship
  // changes, at the cache's current data-write count; it confirms on the first successful
  // write after that, and then stays confirmed until it starts again.
  // NOTE: `dataUpdateCount` (like `isFetchedAfterMount`) also counts `setQueryData` writes, not
  // only server reads. Today the only same-page writer is `data/draftCache`'s `dropDraft`, which
  // runs on the composer, not while this hook waits. A future write to this key on the wire
  // while the gate waits would confirm the cached rows early: keep such writes off this page,
  // or make them invalidate only.
  const writes = queryClient.getQueryState(queryKey)?.dataUpdateCount ?? 0
  const gateKey = `${exerciseId}|${author}`
  const [gate, setGate] = useState({ key: gateKey, baseline: writes, confirmed: false })
  if (gate.key !== gateKey) {
    setGate({ key: gateKey, baseline: writes, confirmed: false })
  } else if (!gate.confirmed && isSuccess && writes > gate.baseline) {
    setGate({ ...gate, confirmed: true })
  }
  const shown = gate.key === gateKey
    && (gate.confirmed || (isSuccess && writes > gate.baseline))

  const mine = new Set(membership.orgs.map(o => o.personaId))
  const drafts = author && shown
    ? newestSavedFirst((data ?? [])
      .filter(r => r.state === 'draft' && mine.has(r.orgPersonaId)))
    : []
  let status: DraftReleasesState['status'] = 'loading'
  if (!author || (isError && isDenied(error))) status = 'hidden'
  else if (shown) status = 'ready'
  else if (isError && !isFetching) status = 'error'
  return { status, drafts, orgs: membership.orgs, refetch }
}
