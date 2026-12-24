/**
 * features/controller/topStoriesBoard/boardModel.ts
 * ---------------------------------------------------------------------------
 * The board's pure rules (exercise-portal story 22, #785; PRT-004). STAFF world, no UI.
 *
 * It mirrors the participant read the portal's Top Stories module makes
 * (`GET /api/channels/news/content?featured=true&limit=7`, `ContentReadService.ReadPageAsync`):
 * published News items of an ENABLED outlet, featured first by rank, then everything else newest
 * first, ties broken by publish instant then id. The first of those is the lead. The server is the
 * authority on the order participants get; this only shows staff the same order.
 *
 * Retracted (and draft / scheduled) items are never on the board and can never be pinned.
 */

import type { ChannelContentStaffDto } from '@/features/channels/contract'

/** The only channel Top Stories draws from (story 09; Q-E3-9 default: News only). */
export const BOARD_CHANNEL = 'news'

/** The portal module's size: the lead plus six cards (story 09). */
export const PORTAL_SLOTS = 7

/** The most ids `feature/reorder` accepts (`ContentPublishService.MaxFeaturedReorder`). */
export const MAX_FEATURED_REORDER = 50

export interface BoardRow {
  readonly item: ChannelContentStaffDto
  /** Among the stories participants get. */
  readonly onPortal: boolean
  /** The first story participants get. */
  readonly isLead: boolean
  /** The item's outlet is switched off, so participants never get it. */
  readonly outletOff: boolean
}

export interface Board {
  /** Featured items in rank order (all of them, so a reorder never drops one). */
  readonly pinned: readonly BoardRow[]
  /** The most recent other stories that fill the rest of the portal's slots. */
  readonly fallback: readonly BoardRow[]
  /** Every published, unpinned story, newest first: what can be pinned. */
  readonly addable: readonly ChannelContentStaffDto[]
  /** The rank a newly pinned item receives. */
  readonly nextRank: number
}

function publishedAt(item: ChannelContentStaffDto): number {
  const at = Date.parse(item.publishedScenarioTime ?? '')
  return Number.isNaN(at) ? 0 : at
}

function byRecency(a: ChannelContentStaffDto, b: ChannelContentStaffDto): number {
  return publishedAt(b) - publishedAt(a) || a.id.localeCompare(b.id)
}

function byRank(a: ChannelContentStaffDto, b: ChannelContentStaffDto): number {
  return (a.featuredRank ?? 0) - (b.featuredRank ?? 0) || byRecency(a, b)
}

export function buildBoard(
  items: readonly ChannelContentStaffDto[],
  disabledOutletIds: ReadonlySet<string> = new Set(),
): Board {
  const published = items.filter(item =>
    item.channelId === BOARD_CHANNEL
    && item.status === 'published'
    && item.publishedScenarioTime !== null)
  const featured = published.filter(item => item.featuredRank !== null).sort(byRank)
  const others = published.filter(item => item.featuredRank === null).sort(byRecency)

  let shown = 0
  const toRow = (item: ChannelContentStaffDto): BoardRow => {
    const outletOff = disabledOutletIds.has(item.outlet.id)
    const onPortal = !outletOff && shown < PORTAL_SLOTS
    const isLead = onPortal && shown === 0
    if (onPortal) shown += 1
    return { item, onPortal, isLead, outletOff }
  }
  const pinned = featured.map(toRow)
  const fallback = others.map(toRow).filter(row => row.onPortal)

  return {
    pinned,
    fallback,
    addable: others,
    nextRank: featured.reduce((max, item) => Math.max(max, item.featuredRank ?? 0), 0) + 1,
  }
}

export type MoveDirection = 'up' | 'down'

/** `ids` with `id` swapped with its neighbour, or null when it cannot move that way. */
export function movedIds(
  ids: readonly string[],
  id: string,
  direction: MoveDirection,
): string[] | null {
  const from = ids.indexOf(id)
  const to = direction === 'up' ? from - 1 : from + 1
  const other = ids[to]
  if (from < 0 || other === undefined) return null
  const next = [...ids]
  next[from] = other
  next[to] = id
  return next
}

export function sameOrder(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index])
}
