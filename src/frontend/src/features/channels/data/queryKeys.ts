/**
 * features/channels/data/queryKeys.ts
 * ---------------------------------------------------------------------------
 * React Query keys for the channels data hooks (story 15, #711). Every key is
 * scoped by the session's `exerciseId` so a cache entry can never be served
 * under another exercise (XC-001). The id is a KEY ONLY: it is never put in a
 * URL or a request parameter (the `shellState.ts` rule; see `contentApi.ts`).
 *
 *   ['channels', exerciseId, channelId, 'outlets']
 *   ['channels', exerciseId, channelId, 'content', 'list', filters]
 *   ['channels', exerciseId, channelId, 'content', 'item', outletSlug, contentSlug]
 *
 * `channelContentKey` is the prefix for everything content in one channel, for
 * invalidation. Keys are plain tuples so they compare structurally.
 */

import type { ChannelId } from '../contract'
import type { ContentListFilters } from './contentApi'

export const channelsRootKey = (exerciseId: string) => ['channels', exerciseId] as const

export const outletsKey = (exerciseId: string, channelId: ChannelId) =>
  ['channels', exerciseId, channelId, 'outlets'] as const

export const channelContentKey = (exerciseId: string, channelId: ChannelId) =>
  ['channels', exerciseId, channelId, 'content'] as const

/** Normalized so `{}` and `{ featured: undefined }` share one entry. */
export function normalizeFilters(filters: ContentListFilters): ContentListFilters {
  return {
    ...(filters.outletSlug ? { outletSlug: filters.outletSlug } : {}),
    ...(filters.category ? { category: filters.category } : {}),
    ...(filters.featured ? { featured: true } : {}),
    ...(filters.limit !== undefined ? { limit: filters.limit } : {}),
  }
}

export const contentListKey = (exerciseId: string, channelId: ChannelId, filters: ContentListFilters) =>
  [...channelContentKey(exerciseId, channelId), 'list', normalizeFilters(filters)] as const

export const contentItemKey = (
  exerciseId: string,
  channelId: ChannelId,
  outletSlug: string,
  contentSlug: string,
) => [...channelContentKey(exerciseId, channelId), 'item', outletSlug, contentSlug] as const
