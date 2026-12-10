/**
 * features/controller/content/draftModel.ts
 * ---------------------------------------------------------------------------
 * Pure helpers between the server's staff item and the editor's working copy (a complete
 * `ContentWriteRequest`). STAFF world, no UI.
 */

import type {
  ChannelContentStaffDto,
  ContentKind,
  ContentWriteRequest,
} from '@/features/channels/contract'

/** A new, empty draft of `kind` (version 0, as the contract says for a create). */
export function blankDraft(kind: ContentKind, outletId: string): ContentWriteRequest {
  return {
    kind,
    outletId,
    headline: '',
    dek: null,
    kicker: null,
    category: null,
    bylineName: null,
    bylinePersonaId: null,
    bodyHtml: '',
    heroMediaId: null,
    media: [],
    payload: {},
    background: false,
    featuredRank: null,
    scheduledScenarioTime: null,
    externalSource: null,
    externalRef: null,
    version: 0,
  }
}

/** The write body that reproduces `item` exactly (PUT-replace round trip, the revise `fields`). */
export function toWriteRequest(item: ChannelContentStaffDto): ContentWriteRequest {
  return {
    kind: item.kind,
    outletId: item.outlet.id,
    headline: item.headline,
    dek: item.dek,
    kicker: item.kicker,
    category: item.category,
    bylineName: item.byline?.name ?? null,
    bylinePersonaId: item.byline?.personaId ?? null,
    bodyHtml: item.bodyHtml,
    heroMediaId: item.hero?.id ?? null,
    media: item.media.map(media => ({
      mediaId: media.id,
      role: media.role,
      alt: media.alt === '' ? null : media.alt,
    })),
    payload: item.payload,
    background: item.background,
    featuredRank: item.featuredRank,
    scheduledScenarioTime: item.scheduledScenarioTime,
    externalSource: item.externalSource,
    externalRef: item.externalRef,
    version: item.version,
  }
}

/** Whether a NEW draft has enough to be worth auto-creating (an outlet and a headline). */
export function isCreatable(draft: ContentWriteRequest): boolean {
  return draft.outletId !== '' && draft.headline.trim() !== ''
}

/** The message shown for a featured rank that is not a positive whole number. */
export const RANK_MESSAGE = 'Rank must be a whole number, 1 or more.'

/**
 * Parses a featured-rank text box. `''` means "no rank" (`null`); anything that is not a positive
 * whole number is invalid. ONE rule for the draft path and the published path (PRT-004; the server
 * refuses a rank under 1).
 */
export function parseRank(text: string): { readonly rank: number | null, readonly valid: boolean } {
  const trimmed = text.trim()
  if (trimmed === '') return { rank: null, valid: true }
  const value = Number(trimmed)
  const valid = Number.isInteger(value) && value >= 1
  return { rank: valid ? value : null, valid }
}

function deepEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null) return false
  if (Array.isArray(left) !== Array.isArray(right)) return false
  const leftKeys = Object.keys(left)
  const rightKeys = Object.keys(right)
  if (leftKeys.length !== rightKeys.length) return false
  return leftKeys.every(key => deepEqual(
    (left as Record<string, unknown>)[key],
    (right as Record<string, unknown>)[key],
  ))
}

/** The write-body fields where the working copy differs from the saved item (`version` ignored). */
export function changedFields(
  item: ChannelContentStaffDto,
  draft: ContentWriteRequest,
): (keyof ContentWriteRequest)[] {
  const saved: Record<string, unknown> = { ...toWriteRequest(item) }
  const mine: Record<string, unknown> = { ...draft }
  return (Object.keys(mine) as (keyof ContentWriteRequest)[])
    .filter(key => key !== 'version' && !deepEqual(saved[key], mine[key]))
}

/**
 * True when the change is EXACTLY the background tag: the one field only staff ever see, so the
 * revise need not move the "Updated" stamp. The `payload` is NOT staff-only: it can be
 * participant-visible (a breaking banner, weather product data), so a payload change keeps the
 * stamp unless the controller unchecks it on purpose.
 */
export function isBackgroundOnlyChange(
  item: ChannelContentStaffDto,
  draft: ContentWriteRequest,
): boolean {
  const changed = changedFields(item, draft)
  return changed.length === 1 && changed[0] === 'background'
}
