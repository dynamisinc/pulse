/**
 * features/news/home/homeModel.ts
 * ---------------------------------------------------------------------------
 * Pure selection logic for the outlet home (news story 15; NWS-003, D3-P2, XC-002).
 * No React, no fetching: `OutletHome` feeds it the container's items and draws what it
 * returns, so every rule below is testable without a DOM.
 *
 *  - `selectHomeContent`  published-only, de-duplicated, newest-first by
 *                         `publishedScenarioTime`; picks the lead; fills one block per
 *                         outlet category (hidden when empty); the rest is "Latest".
 *
 * DE-DUPLICATION CONTRACT (no headline appears more than twice on the page):
 *   (a) every LEAD item (the lead, or the whole `list-lead` headline list) is excluded from the
 *       category blocks, Latest and the rail;
 *   (b) Latest is the full newest-first list of everything else, so a story may appear in its
 *       category block AND in Latest;
 *   (c) the rail shows only stories NOT shown in any category block (uncategorised ones, and
 *       those past a block's cap), newest first, capped at `RAIL_LIMIT`; it is omitted when that
 *       set is empty.
 * Category names are de-duplicated (first occurrence wins) before blocks are built. A story whose
 * permalink is not host-relative (`/...`, never `//host`, `\\`, or a scheme) is dropped.
 *  - `resolveLeadMode`    the skin's `layout.homeLead` made safe: `video-lead` needs a
 *                         video hero, `clutter` needs the tabloid skin key AND an injected
 *                         clutter slot (story 14); anything else falls back to `text-lead`.
 *
 * XC-002: nothing here reads `background`, `featuredRank` or any telemetry. A Background
 * item is an ordinary published item; the participant projection does not carry the flag.
 */

import type {
  ChannelContentSummaryDto,
  HomeLead,
  JsonObject,
} from '@/features/channels'
import { TABLOID_SKIN_KEY } from '@/features/channels'

/**
 * A home item. The wire summary plus an optional `payload`. HANDOFF (story 02 container): the
 * summary shape carries no `payload`, so a lead can only be drawn as BREAKING when the container
 * passes rows that include `payload.breaking` (full `ChannelContentDto` rows, or a wire change).
 */
export type HomeItem = ChannelContentSummaryDto & { readonly payload?: JsonObject }

/** Latest 3-4 per category block (NWS-003); we draw four. */
export const CATEGORY_BLOCK_LIMIT = 4
/** Rows drawn in "Latest" before "Load more" (bounded render, NFR-002). */
export const LATEST_PAGE_SIZE = 12
/** Headlines in the rail and in the `list-lead` list. */
export const RAIL_LIMIT = 6
export const LIST_LEAD_LIMIT = 6

export interface CategoryGroup {
  readonly category: string
  readonly items: readonly HomeItem[]
}

export interface HomeContent {
  /** The selected lead (always set when there is any story). */
  readonly lead: HomeItem | null
  /** Ids shown by the lead presentation (the lead, or the `list-lead` headline list). */
  readonly leadItems: readonly HomeItem[]
  readonly categories: readonly CategoryGroup[]
  /** Every other published story, newest first (not yet capped; the list caps its render). */
  readonly latest: readonly HomeItem[]
  /** Stories not shown in any category block or the lead, newest first, capped; empty = no rail. */
  readonly rail: readonly HomeItem[]
  /** Published stories, newest first, lead included. */
  readonly all: readonly HomeItem[]
}

/** True for a host-relative path: one leading `/`, not `//host` or `/\\host`, no control chars. */
export function isHostRelativePermalink(permalink: string): boolean {
  if (!permalink.startsWith('/')) return false
  const second = permalink.charAt(1)
  if (second === '/' || second === '\\') return false
  // eslint-disable-next-line no-control-regex
  return !/[\u0000-\u001f\\]/.test(permalink)
}

function time(item: ChannelContentSummaryDto): number {
  const t = Date.parse(item.publishedScenarioTime)
  return Number.isNaN(t) ? 0 : t
}

/** Published-only (never draft / scheduled / retracted), de-duplicated by id, newest first. */
export function publishedNewestFirst(
  items: readonly HomeItem[],
): readonly HomeItem[] {
  const seen = new Set<string>()
  const kept: HomeItem[] = []
  for (const item of items) {
    // The type says `published`; a stray tombstone or staged row from a bad merge must not render.
    if ((item.state as string) !== 'published' || seen.has(item.id)) continue
    if (!isHostRelativePermalink(item.permalink)) continue
    seen.add(item.id)
    kept.push(item)
  }
  // Array.prototype.sort is stable: ties keep the server's order.
  return kept.sort((a, b) => time(b) - time(a))
}

export interface SelectOptions {
  readonly categories: readonly string[]
  /**
   * The `featured=true` result in the foundation's PRT-004 order (top-ranked first). Optional:
   * without it the lead is the first `featured` item in `items`, else the most recent.
   */
  readonly featured?: readonly HomeItem[]
  /** How many stories the lead presentation consumes (`list-lead` shows a list). */
  readonly leadCount: number
}

const EMPTY: Omit<HomeContent, 'all'> = {
  lead: null,
  leadItems: [],
  categories: [],
  latest: [],
  rail: [],
}

export function selectHomeContent(
  items: readonly HomeItem[],
  { categories, featured, leadCount }: SelectOptions,
): HomeContent {
  const all = publishedNewestFirst(items)

  const byId = new Map(all.map(item => [item.id, item]))
  const featuredFirst = (featured ?? [])
    .map(f => byId.get(f.id))
    .find((f): f is HomeItem => f !== undefined)
  const lead = featuredFirst ?? all.find(item => item.featured) ?? all[0] ?? null
  if (lead === null) return { ...EMPTY, all }

  const others = all.filter(item => item.id !== lead.id)
  const leadItems = [lead, ...others].slice(0, Math.max(1, leadCount))
  const inLead = new Set(leadItems.map(item => item.id))
  const candidates = all.filter(item => !inLead.has(item.id))

  const groups: CategoryGroup[] = []
  const inBlock = new Set<string>()
  for (const category of new Set(categories)) {
    const inCategory = candidates
      .filter(item => item.category === category)
      .slice(0, CATEGORY_BLOCK_LIMIT)
    if (inCategory.length === 0) continue
    groups.push({ category, items: inCategory })
    for (const item of inCategory) inBlock.add(item.id)
  }

  return {
    lead,
    leadItems,
    categories: groups,
    latest: candidates,
    rail: candidates.filter(item => !inBlock.has(item.id)).slice(0, RAIL_LIMIT),
    all,
  }
}

export type ResolvedLeadMode = 'video-lead' | 'text-lead' | 'list-lead' | 'clutter'

/** True when the item's hero is a video the lead can present with a play affordance. */
export function hasVideoHero(item: ChannelContentSummaryDto | null): boolean {
  return item?.hero?.kind === 'video'
}

/** The skin's `homeLead` made safe (D3-P2): see the module header. */
export function resolveLeadMode(args: {
  readonly homeLead: HomeLead
  readonly skinKey: string | undefined
  readonly lead: ChannelContentSummaryDto | null
  readonly hasClutterSlot: boolean
}): ResolvedLeadMode {
  const { homeLead, skinKey, lead, hasClutterSlot } = args
  switch (homeLead) {
    case 'video-lead':
      return hasVideoHero(lead) ? 'video-lead' : 'text-lead'
    case 'list-lead':
      return 'list-lead'
    case 'clutter':
      // Busyness is The Scoop's untrustworthiness signal: honored for the tabloid key only,
      // and only when story 14's module slot is actually supplied.
      return skinKey === TABLOID_SKIN_KEY && hasClutterSlot ? 'clutter' : 'text-lead'
    default:
      return 'text-lead'
  }
}

/** True when a lead row carries a truthy `payload.breaking` (the injected banner then renders). */
export function isBreaking(item: HomeItem | null): boolean {
  return Boolean(item?.payload?.breaking)
}
