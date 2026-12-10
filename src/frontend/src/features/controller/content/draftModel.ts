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
