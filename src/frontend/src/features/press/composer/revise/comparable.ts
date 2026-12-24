/**
 * features/press/composer/revise/comparable.ts
 * ---------------------------------------------------------------------------
 * Adapts an author copy, and the fields on the sheet, to the shape story 10's
 * `changesSinceReview` compares, so a revise conflict draws with the same `DraftDiff`
 * (press-room story 11). Pure.
 *
 * World: participant. No UI.
 */

import type { ApprovalReleaseDto, ReleaseDiffDto } from '../../approval/approvalContract'
import type { ReleaseAuthorDto, ReleaseOrgDto } from '../../contract'
import { effectiveContact, type DraftFields, type SheetImage } from '../sheet/draftModel'

export function comparableRelease(
  release: ReleaseAuthorDto,
  org: ReleaseOrgDto,
): ApprovalReleaseDto {
  return {
    id: release.id,
    state: release.state,
    headline: release.headline,
    bodyHtml: release.bodyHtml,
    payload: {
      org: { name: org.name, outletId: org.outletId },
      contact: release.payload.contact,
      dateline: release.payload.dateline,
      document: release.payload.document,
    },
    media: release.media,
    version: release.version,
    letterhead: null,
  }
}

export function comparableSheet(
  base: ReleaseAuthorDto,
  fields: DraftFields,
  org: ReleaseOrgDto,
): ApprovalReleaseDto {
  const contact = effectiveContact(fields, org)
  const same = comparableRelease(base, org)
  return {
    ...same,
    headline: fields.headline,
    bodyHtml: fields.bodyHtml,
    payload: {
      ...same.payload,
      contact: contact === null || contact.name.trim() === '' ? null : contact,
      dateline: fields.dateline.trim() === '' ? null : fields.dateline.trim(),
      document: fields.document,
    },
  }
}

/** Whether a diff has anything `DraftDiff` can draw. */
export function hasTextChange(diff: ReleaseDiffDto): boolean {
  return diff.headline !== null || diff.dateline !== null || diff.contact.length > 0
    || diff.document !== null || diff.bodyChanged
}

const quoted = (alt: string) => `\u201c${alt.trim()}\u201d`

const described = (image: SheetImage) =>
  image.alt.trim() === '' ? ' with no description' : `: ${quoted(image.alt)}`

/**
 * One sentence per image added, removed or re-described from `before` to `after`: `DraftDiff`
 * draws text only. A cleared description is not a change (it is never sent as one).
 */
export function imageChanges(before: DraftFields, after: DraftFields): string[] {
  const old = new Map(before.images.map(image => [image.mediaId, image]))
  const kept = new Set(after.images.map(image => image.mediaId))
  return [
    ...after.images.flatMap(image => {
      const was = old.get(image.mediaId)
      if (was === undefined) return [`Image added${described(image)}`]
      if (image.alt.trim() === '' || image.alt.trim() === was.alt.trim()) return []
      if (was.alt.trim() === '') return [`Image description added: ${quoted(image.alt)}`]
      return [`Image description changed from ${quoted(was.alt)} to ${quoted(image.alt)}`]
    }),
    ...before.images
      .filter(image => !kept.has(image.mediaId))
      .map(image => `Image removed${described(image)}`),
  ]
}
