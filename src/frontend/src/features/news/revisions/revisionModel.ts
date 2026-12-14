/**
 * features/news/revisions/revisionModel.ts
 * ---------------------------------------------------------------------------
 * Pure helpers for corrections and the retraction tombstone (news-network 08; NWS-013, XC-010).
 * No React, no time: times are `ScenarioDateline`'s job.
 *
 * WHICH REVISIONS SHOW. Only `kind: 'correction'` entries become a visible note. An `update`
 * is the head block's "Updated" stamp (it moves `updatedScenarioTime`); a `silent_rewrite` has
 * no `revisions[]` entry at all (FC-1), so nothing here can ever show one.
 *
 * LABELS. The skin's own words come from `ext.news` string tokens (`correctionLabel`,
 * `tombstoneNotice`, `tombstoneLabel`), each with a neutral default for a skin that sets none.
 *
 * World: participant. Data only.
 */

import type { ChannelContentDto, ContentRevisionDto, OutletSkinTokens } from '@/features/channels'

/** The polite announcement for a correction that arrives while the page is open. */
export const CORRECTION_ANNOUNCEMENT = 'Correction added to this story'

/** The accessible name of the correction section: fixed, identical in every skin. */
export const CORRECTIONS_SECTION_NAME = 'Corrections to this story'

export const DEFAULT_CORRECTION_LABEL = 'Correction'
export const DEFAULT_TOMBSTONE_NOTICE = 'This story has been withdrawn.'
export const DEFAULT_TOMBSTONE_LABEL = 'Retracted'

function extText(skin: OutletSkinTokens, key: string, fallback: string): string {
  const value = skin.ext?.news?.[key]
  if (typeof value !== 'string') return fallback
  const text = value.trim()
  return text === '' ? fallback : text
}

export const correctionLabel = (skin: OutletSkinTokens): string =>
  extText(skin, 'correctionLabel', DEFAULT_CORRECTION_LABEL)

export const tombstoneNotice = (skin: OutletSkinTokens): string =>
  extText(skin, 'tombstoneNotice', DEFAULT_TOMBSTONE_NOTICE)

export const tombstoneLabel = (skin: OutletSkinTokens): string =>
  extText(skin, 'tombstoneLabel', DEFAULT_TOMBSTONE_LABEL)

function epochOf(scenarioTime: string): number {
  const epoch = Date.parse(scenarioTime)
  return Number.isFinite(epoch) ? epoch : 0
}

/**
 * The item's visible corrections in CHRONOLOGICAL order (oldest first; fixed, not a skin
 * choice), ties and unparseable times broken by revision number. Never mutates the item.
 */
export function correctionsOf(item: Pick<ChannelContentDto, 'revisions'>): ContentRevisionDto[] {
  return item.revisions
    .filter(revision => revision.kind === 'correction')
    .sort((a, b) => epochOf(a.scenarioTime) - epochOf(b.scenarioTime) || a.number - b.number)
}

/** The note text, trimmed; `null` for an absent or blank note (the label and time still show). */
export function noteText(revision: ContentRevisionDto): string | null {
  const text = revision.note?.trim() ?? ''
  return text === '' ? null : text
}

/** The revision numbers in `current` that are not in `seen`: what is NEW on this read. */
export function newCorrectionNumbers(
  current: readonly ContentRevisionDto[],
  seen: ReadonlySet<number>,
): number[] {
  return current.filter(revision => !seen.has(revision.number)).map(revision => revision.number)
}
