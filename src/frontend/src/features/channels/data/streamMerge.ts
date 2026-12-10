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
 *   - published: inserted into the FIRST page at its `publishedScenarioTime`
 *     position (newest first; a `featured` list puts it on top), unless the
 *     item does not match the list's filters, is already in a page (dedupe by
 *     id: a frame can race the page's own read), or is older than everything
 *     on a first page that has a later page (it belongs to that later page).
 *   - revised: headline / dek / Updated stamp overwritten in place. The frame
 *     has no body; lists show none.
 *   - retracted: the row is REMOVED. A list is published-only (the server never
 *     returns a retracted row), so the "tombstone" of a list is its absence; an
 *     open article gets the real tombstone (see `toTombstone`).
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
  ContentRevisedDto,
} from '../contract'
import type { ContentListFilters } from './contentApi'

export type ContentListData = InfiniteData<ChannelContentListDto, string | null>

/** Whether a published item belongs in a list with these filters. */
export function matchesFilters(item: ChannelContentSummaryDto, filters: ContentListFilters): boolean {
  if (filters.outletSlug !== undefined && item.outlet.slug !== filters.outletSlug) return false
  if (filters.category !== undefined && item.category !== filters.category) return false
  if (filters.featured === true && !item.featured) return false
  return true
}

function mapPages(
  data: ContentListData,
  transform: (items: readonly ChannelContentSummaryDto[]) => readonly ChannelContentSummaryDto[],
): ContentListData {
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
  if (!matchesFilters(item, filters)) return data
  const present = data.pages.some(page => page.items.some(row => row.id === item.id))
  if (present) return mapPages(data, items => (items.some(row => row.id === item.id) ? items.map(row => (row.id === item.id ? item : row)) : items))
  const first = data.pages[0]
  if (!first) return data
  const publishedAt = Date.parse(item.publishedScenarioTime)
  let index = filters.featured === true
    ? 0
    : first.items.findIndex(row => Date.parse(row.publishedScenarioTime) < publishedAt)
  if (index === -1) {
    // Older than every row on the first page: it belongs to a later page when there is one.
    if (first.nextCursor !== null) return data
    index = first.items.length
  }
  const items = [...first.items.slice(0, index), item, ...first.items.slice(index)]
  return { ...data, pages: [{ ...first, items }, ...data.pages.slice(1)] }
}

/** Applies a `ContentRevised` frame's list-visible fields to the row with that id. */
export function applyRevised(data: ContentListData, frame: ContentRevisedDto): ContentListData {
  return mapPages(data, items =>
    items.some(row => row.id === frame.id)
      ? items.map(row =>
        row.id === frame.id
          ? { ...row, headline: frame.headline, dek: frame.dek, updatedScenarioTime: frame.updatedScenarioTime }
          : row,
      )
      : items,
  )
}

/** Removes the retracted row. */
export function removeRetracted(data: ContentListData, id: string): ContentListData {
  return mapPages(data, items => (items.some(row => row.id === id) ? items.filter(row => row.id !== id) : items))
}

/** The tombstone for a published item and a retraction frame (no headline, no body: XC-010). */
export function toTombstone(item: ChannelContentDto, frame: ContentRetractedDto): ChannelContentTombstoneDto {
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
