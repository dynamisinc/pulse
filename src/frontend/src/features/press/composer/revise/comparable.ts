/**
 * features/press/composer/revise/comparable.ts
 * ---------------------------------------------------------------------------
 * Adapts an author copy, and the fields on the sheet, to the shape story 10's
 * `changesSinceReview` compares, so a revise conflict draws with the same `DraftDiff`
 * (press-room story 11). Pure.
 *
 * World: participant. No UI.
 */

import type { ApprovalReleaseDto } from '../../approval/approvalContract'
import type { ReleaseAuthorDto, ReleaseOrgDto } from '../../contract'
import { effectiveContact, type DraftFields } from '../sheet/draftModel'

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
