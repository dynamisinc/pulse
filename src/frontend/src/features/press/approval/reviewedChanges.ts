/**
 * features/press/approval/reviewedChanges.ts
 * ---------------------------------------------------------------------------
 * What changed in a release WHILE an approver was reviewing it (press-room story 10; story 06
 * gate 1: approve carries the reviewed `version`, and a changed release is a 409). The server's
 * diff compares with an earlier request, not with what is on this screen, so this compares the
 * copy first read with the copy read now, in the same shape `DraftDiff` draws. Plain text only.
 *
 * World: participant. No UI.
 */

import { sanitizeBodyHtml } from '@/features/channels/primitives/body/sanitizeBody'
import type {
  ApprovalDetailDto,
  ApprovalReleaseDto,
  ApprovalSummaryDto,
  ContactField,
  ReleaseDiffDto,
} from './approvalContract'

const FIELDS: readonly ContactField[] = ['name', 'title', 'phone', 'email']

const plain = (html: string) =>
  (new DOMParser().parseFromString(sanitizeBodyHtml(html), 'text/html').body.textContent ?? '')

const change = (before: string | null, after: string | null) =>
  before === after ? null : { before, after }

/** Whether the two reads are a different release to decide on. */
export function hasChanged(before: ApprovalReleaseDto, after: ApprovalReleaseDto): boolean {
  const content = (r: ApprovalReleaseDto) => JSON.stringify([
    r.headline, r.bodyHtml, r.payload.dateline, r.payload.contact, r.payload.document,
    r.media.map(m => [m.id, m.alt]),
  ])
  return before.version !== after.version || content(before) !== content(after)
}

/** What goes out besides the content: a change here must be read before deciding, too. */
export const askedFor = (a: ApprovalSummaryDto) => JSON.stringify(
  [a.timing.action, a.timing.scheduledScenarioTime, a.crossPost, a.crossPostText],
)

/** What an approver has in front of them. */
export interface Shown {
  readonly approvalId: string
  readonly asked: string
  readonly release: ApprovalReleaseDto
}

export const shownOf = ({ approval, release }: ApprovalDetailDto): Shown =>
  ({ approvalId: approval.approvalId, asked: askedFor(approval), release })

/** Whether `current` is a different thing to decide on: never decide on it unseen. */
export function differsFromShown(shown: Shown, current: ApprovalDetailDto): boolean {
  return current.approval.approvalId !== shown.approvalId
    || askedFor(current.approval) !== shown.asked
    || hasChanged(shown.release, current.release)
}

const images = (r: ApprovalReleaseDto) =>
  JSON.stringify(r.media.filter(m => m.kind === 'image').map(m => [m.id, m.alt]))

export const imagesChanged = (before: ApprovalReleaseDto, after: ApprovalReleaseDto) =>
  images(before) !== images(after)

export function changesSinceReview(
  before: ApprovalReleaseDto,
  after: ApprovalReleaseDto,
  scenarioTime: string,
): ReleaseDiffDto {
  const [oldBody, newBody] = [plain(before.bodyHtml), plain(after.bodyHtml)]
  const [oldFile, newFile] = [before.payload.document, after.payload.document]
  return {
    baseline: { outcome: 'closed', scenarioTime },
    headline: change(before.headline, after.headline),
    dateline: change(before.payload.dateline, after.payload.dateline),
    contact: FIELDS.flatMap(field => {
      const found = change(
        before.payload.contact?.[field] ?? null, after.payload.contact?.[field] ?? null,
      )
      return found === null ? [] : [{ field, ...found }]
    }),
    document: oldFile?.mediaId === newFile?.mediaId ? null : { before: oldFile, after: newFile },
    // The markup counts: a link or a format can change with the words untouched.
    bodyChanged: before.bodyHtml !== after.bodyHtml,
    body: oldBody === newBody
      ? []
      : [{ op: 'removed', text: oldBody }, { op: 'added', text: newBody }],
  }
}
