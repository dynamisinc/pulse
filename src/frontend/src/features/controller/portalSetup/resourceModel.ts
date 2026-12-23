/**
 * features/controller/portalSetup/resourceModel.ts
 * ---------------------------------------------------------------------------
 * The pure model of one Resources shelf form (exercise-portal story 16): the draft, the
 * full-replace write body, the reapply after a 409, and which field a server message belongs to.
 * STAFF world, no UI.
 */

import type { PortalResourceWriteRequest } from '@/features/portal/contract'
import type { StaffResource } from './types'

export interface ResourceDraft {
  readonly title: string
  readonly summary: string
  readonly bodyHtml: string
  readonly mediaAssetId: string | null
  /** For the thumbnail only; never sent. */
  readonly mediaUrl: string | null
  readonly mediaKind: string | null
  readonly visible: boolean
}

export const EMPTY_DRAFT: ResourceDraft = {
  title: '',
  summary: '',
  bodyHtml: '',
  mediaAssetId: null,
  mediaUrl: null,
  mediaKind: null,
  visible: true,
}

export function draftOf(row: StaffResource): ResourceDraft {
  return {
    title: row.title,
    summary: row.summary ?? '',
    bodyHtml: row.bodyHtml ?? '',
    mediaAssetId: row.mediaAssetId ?? row.media?.id ?? null,
    mediaUrl: row.media?.url ?? null,
    mediaKind: row.media?.kind ?? null,
    visible: row.visible,
  }
}

export function toWrite(draft: ResourceDraft, version: number): PortalResourceWriteRequest {
  return {
    title: draft.title.trim(),
    summary: draft.summary.trim() === '' ? null : draft.summary.trim(),
    bodyHtml: draft.bodyHtml.trim() === '' ? null : draft.bodyHtml,
    mediaAssetId: draft.mediaAssetId,
    visible: draft.visible,
    version,
  }
}

const FIELDS = [
  { key: 'title', label: 'Title' },
  { key: 'summary', label: 'Summary' },
  { key: 'bodyHtml', label: 'Body' },
  { key: 'mediaAssetId', label: 'Image' },
  { key: 'visible', label: 'Visibility' },
] as const

/** The user's own changes laid over a newer row; fields both changed keep theirs and are named. */
export function reapplyResource(
  draft: ResourceDraft,
  oldRow: StaffResource,
  newRow: StaffResource,
): { draft: ResourceDraft; overlapping: string[] } {
  const before = draftOf(oldRow)
  let next = draftOf(newRow)
  const overlapping: string[] = []
  for (const { key, label } of FIELDS) {
    if (draft[key] === before[key]) continue
    if (next[key] !== before[key] && next[key] !== draft[key]) overlapping.push(label)
    next = { ...next, [key]: draft[key] }
    if (key === 'mediaAssetId') {
      next = { ...next, mediaUrl: draft.mediaUrl, mediaKind: draft.mediaKind }
    }
  }
  return { draft: next, overlapping }
}

export type ResourceFieldErrors = Partial<Record<'title' | 'summary' | 'body' | 'media', string>>

/** The server sends one readable string of sentences; put each on the field it names. */
export function fieldErrors(message: string): ResourceFieldErrors {
  const errors: ResourceFieldErrors = {}
  const patterns = [
    ['title', /\btitle\b/i],
    ['summary', /\bsummary\b/i],
    ['body', /\bbody\b/i],
    ['media', /\b(media asset|PDF)\b/i],
  ] as const
  for (const sentence of message.split(/(?<=\.)\s+/)) {
    const field = patterns.find(([, pattern]) => pattern.test(sentence))?.[0]
    if (field) errors[field] = errors[field] ? `${errors[field]} ${sentence}` : sentence
  }
  return errors
}
