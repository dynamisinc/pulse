/**
 * features/controller/content/useContentData.ts
 * ---------------------------------------------------------------------------
 * React Query hooks over the content service seam (STAFF world, no UI).
 *
 *  - `useContentList(filters)`   the list, POLLING for live sync (`CONTENT_POLL_MS`); a
 *                                background tab does not poll (React Query's default), and the
 *                                list keeps its last rows across a failed poll.
 *  - `useContentItem(id)`        one item (the editor's source of truth after a conflict).
 *  - `useContentPreview(id, v)`  the participant view of an item; `v` (the item's `version`)
 *                                is part of the key, so a save re-fetches the preview.
 *  - `useContentOutlets()`       the staff outlet list (for the outlet filter and select).
 *  - `useContentActions()`       the write calls. Each resolves with the server's answer (or
 *                                throws a `ContentApiError`) and invalidates the list and the item,
 *                                so the rows converge without waiting for the next poll.
 *
 * Every key carries the active `exerciseId` as a CACHE KEY ONLY (never sent, COR-001), so an
 * in-place exercise switch cannot show the previous exercise's rows.
 */

import { useMemo } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useExerciseContext } from '@/core/exerciseContext'
import type { ChannelContentStaffDto, ContentWriteRequest, PublishOptions } from '@/features/channels/contract'
import { getContentService } from './contentService'
import type {
  ContentListFilters,
  ContentPreviewDto,
  ContentPublishResponse,
  ContentReviseBody,
  ContentScheduleBody,
  StaffOutletDto,
} from './types'

/** How often the list re-reads (the story says "polling for live sync"). */
export const CONTENT_POLL_MS = 4000

export const contentKeys = {
  all: (exerciseId: string) => ['content-items', exerciseId] as const,
  list: (exerciseId: string, filters: Pick<ContentListFilters, 'channel' | 'outletId' | 'status' | 'kind'>) =>
    ['content-items', exerciseId, 'list', filters.channel, filters.outletId, filters.status, filters.kind] as const,
  item: (exerciseId: string, id: string) => ['content-items', exerciseId, 'item', id] as const,
  preview: (exerciseId: string, id: string, version: number) =>
    ['content-items', exerciseId, 'preview', id, version] as const,
  outlets: (exerciseId: string) => ['content-items', exerciseId, 'outlets'] as const,
}

export function useContentList(filters: Pick<ContentListFilters, 'channel' | 'outletId' | 'status' | 'kind'>) {
  const { exerciseId } = useExerciseContext()
  return useQuery<ChannelContentStaffDto[]>({
    queryKey: contentKeys.list(exerciseId, filters),
    queryFn: () => getContentService().list(filters),
    refetchInterval: CONTENT_POLL_MS,
    staleTime: 0,
  })
}

/** `retry` overrides the client's default for this caller only. */
export function useContentItem(
  id: string | null,
  options: { readonly retry?: (failureCount: number, error: Error) => boolean } = {},
) {
  const { exerciseId } = useExerciseContext()
  return useQuery<ChannelContentStaffDto>({
    queryKey: contentKeys.item(exerciseId, id ?? ''),
    queryFn: () => getContentService().get(id ?? ''),
    enabled: id !== null,
    staleTime: 0,
    // Spread, not `retry: options.retry`: an explicit undefined would replace the client default.
    ...(options.retry ? { retry: options.retry } : {}),
  })
}

export function useContentPreview(id: string | null, version: number) {
  const { exerciseId } = useExerciseContext()
  return useQuery<ContentPreviewDto>({
    queryKey: contentKeys.preview(exerciseId, id ?? '', version),
    queryFn: () => getContentService().preview(id ?? ''),
    enabled: id !== null,
    staleTime: 0,
  })
}

export function useContentOutlets() {
  const { exerciseId } = useExerciseContext()
  return useQuery<StaffOutletDto[]>({
    queryKey: contentKeys.outlets(exerciseId),
    queryFn: () => getContentService().outlets(),
    staleTime: 60_000,
  })
}

export interface ContentActions {
  /** A fresh read of one item (no cache), e.g. to reload after a 409. */
  get(id: string): Promise<ChannelContentStaffDto>
  addDefaultOutlets(channelId: string): Promise<readonly StaffOutletDto[]>
  create(body: ContentWriteRequest): Promise<ChannelContentStaffDto>
  update(id: string, body: ContentWriteRequest): Promise<ChannelContentStaffDto>
  remove(id: string): Promise<readonly string[]>
  publish(id: string, options: PublishOptions | null): Promise<ContentPublishResponse>
  schedule(id: string, body: ContentScheduleBody): Promise<ChannelContentStaffDto>
  unschedule(id: string): Promise<ChannelContentStaffDto>
  retract(id: string, clearAlerts?: boolean): Promise<ChannelContentStaffDto>
  restore(id: string): Promise<ChannelContentStaffDto>
  revise(id: string, body: ContentReviseBody): Promise<ChannelContentStaffDto>
  feature(id: string, rank: number | null): Promise<ChannelContentStaffDto>
}

export function useContentActions(): ContentActions {
  const { exerciseId } = useExerciseContext()
  const client = useQueryClient()
  return useMemo<ContentActions>(() => {
    const converge = async (): Promise<void> => {
      await client.invalidateQueries({ queryKey: contentKeys.all(exerciseId) })
    }
    const settle = async <T>(call: () => Promise<T>): Promise<T> => {
      const result = await call()
      void converge()
      return result
    }
    return {
      get: id => getContentService().get(id),
      addDefaultOutlets: channelId => settle(() => getContentService().addDefaultOutlets(channelId)),
      create: body => settle(() => getContentService().create(body)),
      update: (id, body) => settle(() => getContentService().update(id, body)),
      remove: id => settle(() => getContentService().remove(id)),
      publish: (id, options) => settle(() => getContentService().publish(id, options)),
      schedule: (id, body) => settle(() => getContentService().schedule(id, body)),
      unschedule: id => settle(() => getContentService().unschedule(id)),
      retract: (id, clearAlerts) => settle(() => getContentService().retract(id, clearAlerts)),
      restore: id => settle(() => getContentService().restore(id)),
      revise: (id, body) => settle(() => getContentService().revise(id, body)),
      feature: (id, rank) => settle(() => getContentService().feature(id, rank)),
    }
  }, [client, exerciseId])
}
