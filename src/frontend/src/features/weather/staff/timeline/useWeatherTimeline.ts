/**
 * features/weather/staff/timeline/useWeatherTimeline.ts
 * ---------------------------------------------------------------------------
 * The timeline's data (weather story 12). STAFF world, no UI.
 *
 *  - One React Query read, polled (`CONTENT_POLL_MS`): a new draft, schedule, unschedule or a
 *    failed scheduled publish sends no frame and appears within one poll.
 *  - Live: weather publish / revise / retract frames, a hub resync and (through `refresh`, which
 *    the clock hook calls) a clock change all go through one burst-safe refetch window.
 *  - `announcement` is the stream's coalesced polite text for new publishes (NFR-001/002).
 *
 * The key carries `exerciseId` as a CACHE KEY ONLY (never sent; the server scopes, XC-001).
 * A refetch replaces the data in place, so focus and scroll survive.
 */

import { useCallback, useEffect, useMemo, useRef } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useExerciseContext } from '@/core/exerciseContext'
import {
  createRefetchScheduler,
  useChannelStream,
  useExerciseBoundFrames,
  type RefetchScheduler,
  type UseChannelStreamOptions,
} from '@/features/channels/data'
import { CONTENT_POLL_MS } from '@/features/controller/content/useContentData'
import { weatherReadKey } from '../../hooks/weatherQueryKeys'
import { fetchWeatherTimeline } from './weatherTimelineService'

export const weatherTimelineKey = (exerciseId: string) =>
  [...weatherReadKey(exerciseId), 'staff-timeline'] as const

/** Injectable stream plumbing (tests). Both must be stable references. */
export type TimelineStreamOptions = Pick<UseChannelStreamOptions, 'connection' | 'scheduleFrame'>

const announcementFor = (count: number): string =>
  count === 1 ? '1 new weather item published' : `${count} new weather items published`

export function useWeatherTimeline(stream?: TimelineStreamOptions) {
  const { exerciseId } = useExerciseContext()
  const client = useQueryClient()
  const queryKey = useMemo(() => weatherTimelineKey(exerciseId), [exerciseId])
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => fetchWeatherTimeline(signal),
    refetchInterval: CONTENT_POLL_MS,
    staleTime: 0,
  })

  const scheduler = useRef<RefetchScheduler | null>(null)
  useEffect(() => {
    const created = createRefetchScheduler(client, queryKey)
    scheduler.current = created
    return () => {
      created.dispose()
      scheduler.current = null
    }
  }, [client, queryKey])
  const refresh = useCallback(() => scheduler.current?.schedule(), [])

  const scheduleFrame = useExerciseBoundFrames(exerciseId, stream?.scheduleFrame)
  const { announcement, announcementSeq } = useChannelStream({
    channelId: 'weather',
    connection: stream?.connection,
    scheduleFrame,
    formatAnnouncement: announcementFor,
    onPublished: refresh,
    onRevised: refresh,
    onRetracted: refresh,
    onResync: refresh,
  })

  return {
    data: query.data,
    isError: query.isError,
    /** The first read failed and nothing is held (a retry goes back to "pending"). */
    loadFailed: query.data === undefined && query.errorUpdateCount > 0,
    refetch: query.refetch,
    refresh,
    announcement,
    announcementSeq,
  }
}
