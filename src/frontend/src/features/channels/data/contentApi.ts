/**
 * features/channels/data/contentApi.ts
 * ---------------------------------------------------------------------------
 * The participant read calls behind the channels data hooks (channels-
 * foundation story 15, #711; FC-4). Plain async functions over the SHARED axios
 * client (`api`), each response run through the story-02 runtime guards: an
 * out-of-shape body THROWS (fail closed), it is never cast. Every call goes
 * through `withChannelsMock()`, so fixtures answer until the route is live and
 * nothing else changes when it is.
 *
 * ISOLATION (XC-001, COR-001). No function here takes, builds or sends an
 * exercise id: the server resolves scope from the session. Paths are
 * `/outlets`, `/channels/{channelId}/content[/{outletSlug}/{contentSlug}]`
 * only; `exerciseId` appears nowhere but the React Query keys (`queryKeys.ts`).
 *
 * NOT-FOUND. A permalink 404 (unknown, draft, scheduled, cross-exercise, or a
 * disabled channel/outlet: one indistinguishable 404, FC-9.1) is returned as
 * the `not-found` result, not thrown, so a page renders `ChannelNotFound`
 * from a status and never reaches an error boundary. A list or outlets 404 is
 * `not-found` too (a marked empty page / result). Every other failure
 * throws and is retried by the app's `queryClient` defaults.
 *
 * World: participant (data only). No React, no MUI, no COBRA.
 */

import { isAxiosError } from 'axios'
import { api } from '@/core/services/api'
import {
  isChannelContentListDto,
  isChannelContentReadDto,
  isOutletDto,
  type ChannelContentReadDto,
  type ChannelId,
  type OutletDto,
} from '../contract'
import { withChannelsMock } from '../mocks'
import type { ContentListPage } from './streamMerge'

/** The status a list / outlets read reports (a page branches on it, never on a thrown error). */
export type ChannelReadStatus = 'loading' | 'ready' | 'not-found' | 'error'

/** The list filters FC-4 supports (`limit` is the page size; `cursor` is internal paging). */
export interface ContentListFilters {
  readonly outletSlug?: string
  readonly category?: string
  readonly featured?: boolean
  readonly limit?: number
}

/** What a permalink read resolves to. */
export type ContentReadResult =
  | { readonly status: 'found'; readonly content: ChannelContentReadDto }
  | { readonly status: 'not-found' }

/** What an outlets read resolves to. */
export type OutletsReadResult =
  | { readonly status: 'found'; readonly outlets: readonly OutletDto[] }
  | { readonly status: 'not-found' }

const isNotFound = (error: unknown): boolean =>
  isAxiosError(error) && error.response?.status === 404

/**
 * `GET /api/outlets?channel={channelId}`: the exercise's enabled outlets for a channel.
 * A 404 (unknown or disabled channel) is `not-found`, not thrown.
 */
export async function fetchOutlets(channelId: ChannelId): Promise<OutletsReadResult> {
  let body: unknown
  try {
    const response = await api.get<unknown>(
      '/outlets',
      withChannelsMock({ params: { channel: channelId } }),
    )
    body = response.data
  } catch (error) {
    if (isNotFound(error)) return { status: 'not-found' }
    throw error
  }
  if (!Array.isArray(body) || !body.every(isOutletDto)) {
    throw new Error(`fetchOutlets: invalid outlet list for channel "${channelId}"`)
  }
  return { status: 'found', outlets: body }
}

/** `GET /api/channels/{channelId}/content?outlet=&category=&featured=&limit=&cursor=`. */
export async function fetchContentPage(
  channelId: ChannelId,
  filters: ContentListFilters,
  cursor: string | null,
): Promise<ContentListPage> {
  const params: Record<string, string | number | boolean> = {}
  if (filters.outletSlug) params.outlet = filters.outletSlug
  if (filters.category) params.category = filters.category
  if (filters.featured) params.featured = true
  if (filters.limit !== undefined) params.limit = filters.limit
  if (cursor !== null) params.cursor = cursor
  let body: unknown
  try {
    const response = await api.get<unknown>(
      `/channels/${encodeURIComponent(channelId)}/content`,
      withChannelsMock({ params }),
    )
    body = response.data
  } catch (error) {
    // Unknown / disabled channel or outlet: one indistinguishable 404, surfaced as a marked
    // empty page so the page can render ChannelNotFound from a status.
    if (isNotFound(error)) return { items: [], nextCursor: null, notFound: true }
    throw error
  }
  if (!isChannelContentListDto(body)) {
    throw new Error(`fetchContentPage: invalid content list for channel "${channelId}"`)
  }
  return body
}

/** `GET /api/channels/{channelId}/content/{outletSlug}/{contentSlug}`; a 404 is `not-found`. */
export async function fetchContentItem(
  channelId: ChannelId,
  outletSlug: string,
  contentSlug: string,
): Promise<ContentReadResult> {
  const path =
    `/channels/${encodeURIComponent(channelId)}/content/` +
    `${encodeURIComponent(outletSlug)}/${encodeURIComponent(contentSlug)}`
  try {
    const response = await api.get<unknown>(path, withChannelsMock())
    if (!isChannelContentReadDto(response.data)) {
      throw new Error(
        `fetchContentItem: invalid content body for "${channelId}/${outletSlug}/${contentSlug}"`,
      )
    }
    return { status: 'found', content: response.data }
  } catch (error) {
    if (isNotFound(error)) return { status: 'not-found' }
    throw error
  }
}
