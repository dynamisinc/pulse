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
 * A home item. Normally the wire summary; the optional `payload` is present when the
 * container passes full `ChannelContentDto` rows (the summary shape does not carry it).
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
  /** Published stories, newest first, lead included. */
  readonly all: readonly HomeItem[]
}

function time(item: ChannelContentSummaryDto): number {
  const t = Date.parse(item.publishedScenarioTime)
  return Number.isNaN(t) ? 0 : t
}

/** Published-only (never draft / scheduled / retracted), de-duplicated by id, newest first. */
export function publishedNewestFirst(
  items: readonly ChannelContentSummaryDto[],
): readonly HomeItem[] {
  const seen = new Set<string>()
  const kept: HomeItem[] = []
  for (const item of items) {
    // The type says `published`; a stray tombstone or staged row from a bad merge must not render.
    if ((item.state as string) !== 'published' || seen.has(item.id)) continue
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
  readonly featured?: readonly ChannelContentSummaryDto[]
  /** How many stories the lead presentation consumes (`list-lead` shows a list). */
  readonly leadCount: number
}

export function selectHomeContent(
  items: readonly ChannelContentSummaryDto[],
  { categories, featured, leadCount }: SelectOptions,
): HomeContent {
  const all = publishedNewestFirst(items)
  if (all.length === 0) return { lead: null, leadItems: [], categories: [], latest: [], all }

  const byId = new Map(all.map(item => [item.id, item]))
  const featuredFirst = (featured ?? [])
    .map(f => byId.get(f.id))
    .find((f): f is HomeItem => f !== undefined)
  const lead = featuredFirst ?? all.find(item => item.featured) ?? all[0] ?? null
  if (lead === null) return { lead: null, leadItems: [], categories: [], latest: [], all }

  const others = all.filter(item => item.id !== lead.id)
  const leadItems = [lead, ...others].slice(0, Math.max(1, leadCount))
  const shown = new Set(leadItems.map(item => item.id))

  const groups: CategoryGroup[] = []
  for (const category of categories) {
    const inCategory = all
      .filter(item => item.category === category && item.id !== lead.id)
      .slice(0, CATEGORY_BLOCK_LIMIT)
    if (inCategory.length > 0) groups.push({ category, items: inCategory })
  }

  return {
    lead,
    leadItems,
    categories: groups,
    latest: all.filter(item => !shown.has(item.id)),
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
