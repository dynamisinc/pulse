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
 * back as "Scheduled" from the cache. While nothing is being read, other releases' frames cost
 * nothing, however fast.
 * A frame that lands DURING a read (whose answer may predate it) queues one follow-up after it
 * settles, through the foundation's throttled `createRefetchScheduler`; that includes a frame
 * about any other release, so those cost one throttled follow-up while a read is in flight.
 *
 * World: participant (data only).
 */

import { useEffect, useMemo, useRef } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  createRefetchScheduler,
  useChannelStream,
  type RefetchScheduler,
  type UseContentListOptions,
} from '@/features/channels/data'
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
  /** False until the first read since this consumer mounted has settled. */
  readonly isFetchedAfterMount: boolean
}

export function useScheduledReleases(
  stream?: UseContentListOptions['stream'],
): ScheduledReleases {
  const { exerciseId } = useExerciseContext()
  const membership = useReleaseOrgs()
  const member = membership.status === 'ready'
  const queryClient = useQueryClient()
  const queryKey = useMemo(
    () => [...pressRootKey(exerciseId), 'scheduled'] as const,
    [exerciseId],
  )
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => fetchScheduledReleases(signal),
    enabled: member,
    refetchOnMount: 'always',
  })
  const schedulerRef = useRef<RefetchScheduler | null>(null)
  useEffect(() => {
    const scheduler = createRefetchScheduler(queryClient, queryKey)
    schedulerRef.current = scheduler
    return () => {
      scheduler.dispose()
      schedulerRef.current = null
    }
  }, [queryClient, queryKey])
  /** `frame` null: always re-read (reconnect). */
  const reread = (frame: { readonly id: string; readonly permalink: string } | null) => {
    if (queryClient.isFetching({ queryKey, exact: true }) > 0) {
      schedulerRef.current?.refetchAfterSettle()
      return
    }
    // Otherwise only a frame about a listed release matters: a burst costs no requests.
    const listed = frame === null || (query.data ?? [])
      .some(r => r.id === frame.id || r.permalink === frame.permalink)
    if (listed) schedulerRef.current?.schedule()
  }
  useChannelStream({
    channelId: 'press',
    ...stream,
    enabled: member && stream?.enabled !== false,
    onPublished: reread,
    onRetracted: reread,
    onResync: () => reread(null),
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
  return {
    status,
    releases,
    orgs: membership.orgs,
    refetch: query.refetch,
    isFetchedAfterMount: query.isFetchedAfterMount,
  }
}
