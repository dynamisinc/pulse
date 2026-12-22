/**
 * features/channels/data/streamMerge.ts
 * ---------------------------------------------------------------------------
 * PURE cache-merge functions for the live content frames (channels-foundation
 * story 15, #711; FC-5). `useContentList` / `useContentItem` call these inside
 * `queryClient.setQueryData`, so a pushed `ContentPublished` / `ContentRevised`
 * / `ContentRetracted` updates what is on screen WITHOUT refetching the page.
 * Each returns the SAME reference when nothing changed, so React Query skips
 * the re-render (a burst of unrelated frames costs nothing, NFR-002).
 *
 * LIST RULES
 *   - published: `publishAction` decides. `insert` puts the item into the FIRST
 *     page at its `publishedScenarioTime` position (newest first), unless it is
 *     already in a page (dedupe by id: a frame can race the page's own read) or
 *     is older than everything on a first page that has a later page (it
 *     belongs to that later page). `invalidate` means the client cannot know
 *     where (or whether) the item belongs, so the caller refetches: a `featured`
 *     list (featured is an ORDERING, not a filter: rows by rank, then every other
 *     row by recency) and an outlet-filtered list receiving an item from another
 *     outlet (the server's `?outlet=` returns the outlet AND its child outlets,
 *     which the client cannot tell apart). `ignore` is a category mismatch.
 *   - revised / retracted: applied BY ID, wherever the row is, whatever outlet
 *     it came from (a child outlet's row sits in its parent's list). A frame for
 *     an id not in the list is a no-op. Revised overwrites headline / dek /
 *     Updated stamp / payload (lists show no body; a frame without `payload` keeps the
 *     row's). Retracted REMOVES the row: a list is
 *     published-only, so the "tombstone" of a list is its absence.
 *
 * ITEM RULES
 *   - retracted: the cached published item is swapped, in place, for the
 *     tombstone derived from it (identity fields + the frame's retraction time).
 *   No cached item (nothing open) means nothing to swap.
 *
 * World: participant (data only). No React.
 */

import type { InfiniteData } from '@tanstack/react-query'
import type {
  ChannelContentDto,
  ChannelContentListDto,
  ChannelContentReadDto,
  ChannelContentSummaryDto,
  ChannelContentTombstoneDto,
  ContentRetractedDto,
  ContentRevisedWire,
} from '../contract'
import type { ContentListFilters } from './contentApi'

/** A list page; `notFound` marks the page a 404 (unknown / disabled channel or outlet) became. */
export type ContentListPage = ChannelContentListDto & { readonly notFound?: true }

export type ContentListData = InfiniteData<ContentListPage, string | null>

/** What a pushed `ContentPublished` means for a list. */
export type PublishAction = 'insert' | 'ignore' | 'invalidate'

const sameCategory = (a: string | null | undefined, b: string): boolean =>
  (a ?? '').trim().toLowerCase() === b.trim().toLowerCase()

/**
 * Whether a published item could belong in a list with these filters: the category matches
 * (trimmed, case-insensitive, as the server's equality under its collation) and, when the list
 * is outlet-filtered, the item's own outlet IS that outlet. `featured` is NOT a filter.
 */
export function matchesFilters(
  item: ChannelContentSummaryDto,
  filters: ContentListFilters,
): boolean {
  if (filters.outletSlug !== undefined && item.outlet.slug !== filters.outletSlug) return false
  if (filters.category !== undefined && !sameCategory(item.category, filters.category)) return false
  return true
}

/** See the module header: merge it, drop it, or refetch because the client cannot know. */
export function publishAction(
  item: ChannelContentSummaryDto,
  filters: ContentListFilters,
): PublishAction {
  if (filters.category !== undefined && !sameCategory(item.category, filters.category)) return 'ignore'
  if (filters.featured === true) return 'invalidate'
  if (filters.outletSlug !== undefined && item.outlet.slug !== filters.outletSlug) return 'invalidate'
  return 'insert'
}

/** A 404 page is "no such list": there is nothing to merge into, and it never holds items. */
export const isNotFoundData = (data: ContentListData): boolean => data.pages[0]?.notFound === true

function mapPages(
  data: ContentListData,
  transform: (items: readonly ChannelContentSummaryDto[]) => readonly ChannelContentSummaryDto[],
): ContentListData {
  if (isNotFoundData(data)) return data
  let changed = false
  const pages = data.pages.map(page => {
    const items = transform(page.items)
    if (items === page.items) return page
    changed = true
    return { ...page, items }
  })
  return changed ? { ...data, pages } : data
}

/** Inserts (or updates, if already present) a published item. See the module header. */
export function insertPublished(
  data: ContentListData,
  item: ChannelContentSummaryDto,
  filters: ContentListFilters,
): ContentListData {
  if (isNotFoundData(data) || publishAction(item, filters) !== 'insert') return data
  const present = data.pages.some(page => page.items.some(row => row.id === item.id))
  if (present) {
    return mapPages(data, items =>
      items.some(row => row.id === item.id)
        ? items.map(row => (row.id === item.id ? item : row))
        : items,
    )
  }
  const first = data.pages[0]
  if (!first) return data
  const publishedAt = Date.parse(item.publishedScenarioTime)
  let index = first.items.findIndex(row => Date.parse(row.publishedScenarioTime) < publishedAt)
  if (index === -1) {
    // Older than every row on the first page: it belongs to a later page when there is one.
    if (first.nextCursor !== null) return data
    index = first.items.length
  }
  const items = [...first.items.slice(0, index), item, ...first.items.slice(index)]
  return { ...data, pages: [{ ...first, items }, ...data.pages.slice(1)] }
}

/** Applies a `ContentRevised` frame's list-visible fields to the row with that id. */
export function applyRevised(data: ContentListData, frame: ContentRevisedWire): ContentListData {
  return mapPages(data, items =>
    items.some(row => row.id === frame.id)
      ? items.map(row =>
        row.id === frame.id
          ? {
            ...row,
            headline: frame.headline,
            dek: frame.dek,
            updatedScenarioTime: frame.updatedScenarioTime,
            // Absent = an API that predates the field: keep the row's payload, never wipe it.
            payload: frame.payload ?? row.payload,
          }
          : row,
      )
      : items,
  )
}

/** Removes the retracted row. */
export function removeRetracted(data: ContentListData, id: string): ContentListData {
  return mapPages(data, items =>
    items.some(row => row.id === id) ? items.filter(row => row.id !== id) : items,
  )
}

/** The tombstone for a published item and a retraction frame (no headline, no body: XC-010). */
export function toTombstone(
  item: ChannelContentDto,
  frame: ContentRetractedDto,
): ChannelContentTombstoneDto {
  return {
    id: item.id,
    channelId: item.channelId,
    kind: item.kind,
    outlet: item.outlet,
    slug: item.slug,
    permalink: item.permalink,
    state: 'retracted',
    retractedScenarioTime: frame.retractedScenarioTime,
  }
}

/** Swaps a cached published item for its tombstone; anything else is returned unchanged. */
export function retractContent(
  content: ChannelContentReadDto,
  frame: ContentRetractedDto,
): ChannelContentReadDto {
  return content.state === 'published' && content.id === frame.id ? toTombstone(content, frame) : content
}
