/**
 * features/press/shared/scheduledReleases.ts
 * ---------------------------------------------------------------------------
 * The author-only view of embargoed releases (press-room story 09; PRS-003, D4-003, FU-6). The
 * public reads answer the uniform 404 for a scheduled release, so an org member's wire row and
 * permalink come from the AUTHOR list, `GET /api/press/releases?state=scheduled` (story 04).
 * The query only runs for a person the server says may release as some org (`useReleaseOrgs`
 * is `ready`); everyone else never calls it. The server scopes it to their orgs; the client
 * filters by state and org again. Keyed by exercise (XC-001), never sent.
 *
 * A publish or retraction OF A LISTED RELEASE (matched by id or permalink), and any reconnect,
 * re-reads the list: otherwise a release that left `scheduled` and was then retracted would come
 * back as "Scheduled" from the cache. Other releases' frames cost nothing, however fast.
 *
 * World: participant (data only).
 */

import { useQuery } from '@tanstack/react-query'
import { useChannelStream, type UseContentListOptions } from '@/features/channels/data'
import { api } from '@/core/services/api'
import { useExerciseContext } from '@/core/exerciseContext'
import type { ReleaseAuthorDto } from '../contract'
import { PressContractError, readReleaseAuthorDto, useReleaseOrgs } from '../data'
import { pressRootKey } from '../data/pressKeys'
import { withPressMock } from '../mocks'

export async function fetchScheduledReleases(
  signal?: AbortSignal,
): Promise<readonly ReleaseAuthorDto[]> {
  const { data } = await api.get<unknown>(
    '/press/releases',
    withPressMock({ params: { state: 'scheduled' }, ...(signal ? { signal } : {}) }),
  )
  if (!Array.isArray(data)) throw new PressContractError('release list')
  // `readReleaseAuthorDto` tolerates a blank draft headline, should the server send drafts.
  return data.map(readReleaseAuthorDto)
}

export interface ScheduledReleases {
  /** `loading` until membership and the list are known; `none` for a non-member. */
  readonly status: 'loading' | 'none' | 'ready' | 'error'
  /** Scheduled releases of orgs the person may release as, soonest first. */
  readonly releases: readonly ReleaseAuthorDto[]
  readonly orgs: ReturnType<typeof useReleaseOrgs>['orgs']
  readonly refetch: () => Promise<unknown>
}

export function useScheduledReleases(
  stream?: UseContentListOptions['stream'],
): ScheduledReleases {
  const { exerciseId } = useExerciseContext()
  const membership = useReleaseOrgs()
  const member = membership.status === 'ready'
  const query = useQuery({
    queryKey: [...pressRootKey(exerciseId), 'scheduled'] as const,
    queryFn: ({ signal }) => fetchScheduledReleases(signal),
    enabled: member,
    refetchOnMount: 'always',
  })
  const reread = () => void query.refetch({ cancelRefetch: false })
  // Only a frame about a listed release matters: a controller's burst costs no requests.
  const rereadIfListed = (frame: { readonly id: string; readonly permalink: string }) => {
    const listed = (query.data ?? [])
      .some(r => r.id === frame.id || r.permalink === frame.permalink)
    if (listed) reread()
  }
  useChannelStream({
    channelId: 'press',
    ...stream,
    enabled: member && stream?.enabled !== false,
    onPublished: rereadIfListed,
    onRetracted: rereadIfListed,
    onResync: reread,
  })
  const orgIds = new Set(membership.orgs.map(o => o.personaId))
  const releases = member
    ? (query.data ?? [])
      .filter(r => r.state === 'scheduled' && r.scheduledScenarioTime !== null
        && orgIds.has(r.orgPersonaId))
      .sort((a, b) => Date.parse(a.scheduledScenarioTime ?? '')
        - Date.parse(b.scheduledScenarioTime ?? ''))
    : []
  let status: ScheduledReleases['status'] = 'loading'
  if (membership.status === 'none') status = 'none'
  else if (membership.status === 'error') status = 'error'
  else if (member && query.data !== undefined) status = 'ready'
  else if (member && query.isError) status = 'error'
  return { status, releases, orgs: membership.orgs, refetch: query.refetch }
}
