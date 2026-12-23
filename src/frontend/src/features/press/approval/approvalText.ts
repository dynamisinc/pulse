/**
 * features/press/approval/approvalText.ts
 * ---------------------------------------------------------------------------
 * The wire's words for the approval gate (press-room story 10), and the scenario-time
 * formatting they need (COR-053). Never a wall-clock value, never a word about staff (two
 * worlds: a request closed another way reads "Approval request closed", with no name). Server
 * strings are not shown (NFR-004), except story 06's named approve refusals, which its contract
 * declares participant-safe (`SHOWN_409`), rendered as text.
 *
 * World: participant. No UI.
 */

import { createScenarioTimeFormatter } from '@/features/channels/primitives/dateline/datelineFormats'
import type {
  ApprovalDecisionDto,
  ApprovalStatus,
  ApprovalTimingDto,
  ReleaseAuditEntryDto,
} from './approvalContract'

export function describeTime(iso: string, timeZone: string): string {
  const t = createScenarioTimeFormatter(iso, timeZone, () => '')
  return `${t.absolute()} ${t.zoneName()}`.trim()
}

/** "waiting 12m", from two scenario instants. */
export function waitingText(requestedIso: string, now: number): string {
  const minutes = Math.max(0, Math.floor((now - Date.parse(requestedIso)) / 60_000))
  if (minutes < 60) return `waiting ${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `waiting ${hours}h ${minutes % 60}m`
  return `waiting ${Math.floor(hours / 24)}d ${hours % 24}h`
}

/** What the author asked for. */
export function requestedTimingText(
  timing: Pick<ApprovalTimingDto, 'action' | 'scheduledScenarioTime'>,
  timeZone: string,
): string {
  return timing.action === 'schedule' && timing.scheduledScenarioTime !== null
    ? `embargo until ${describeTime(timing.scheduledScenarioTime, timeZone)}`
    : 'release as soon as it is approved'
}

/** What approving NOW will do (an embargo time that has passed releases at once). */
export function approveTimingText(
  timing: ApprovalTimingDto,
  timeZone: string,
  now: number,
): string {
  const at = timing.scheduledScenarioTime
  if (timing.action !== 'schedule' || at === null) return 'Now'
  return Date.parse(at) > now
    ? `Embargoed until ${describeTime(at, timeZone)} (the author's time)`
    : `Now. The embargo time asked for, ${describeTime(at, timeZone)}, has passed.`
}

export const CHANGED_SINCE_REVIEW_REASON =
  'This release changed while you were reviewing it. Read the changes before you decide.'
export const CHANGED_SINCE_SUBMITTED =
  'This release has changed since it was submitted, so it can only be returned.'
export const STATUS_TEXT: Readonly<Record<ApprovalStatus, string>> = {
  pending: 'This release is waiting for approval.',
  approved: 'This release has been approved.',
  returned: 'This release has been returned to its author.',
  closed: 'This approval request is closed.',
}
export const MOVED_BEFORE_SEND_PROBLEM =
  'This release changed or was submitted again. Nothing was sent. Read the changes, then decide.'
export const NOT_WAITING_PROBLEM = 'This release is no longer waiting for approval. Nothing was sent.'
export const NOTE_REQUIRED_REASON = 'Write a note to the author first. A return needs a note.'
export const NOTE_TOO_LONG_REASON = 'Shorten the note to 2000 characters or fewer.'
export const DECISIONS_CLOSED = 'Decisions cannot be made right now. You can still read the release.'
export const OWN_RELEASE_TEXT =
  'You submitted or wrote this release, so another approver must approve it.'
export const STILL_UNKNOWN_PROBLEM =
  'The wire did not answer, so this may or may not have gone through. Check the release before you try again.'
export const NOTHING_SENT_PROBLEM = 'The wire did not answer. Nothing was sent. Try again.'
export const IDENTITY_PROBLEM =
  'You are now signed in as someone else in another tab. Nothing was sent. Reload to continue.'

/** Story 06's `ContentChangedMessage`: the content is not what was submitted. */
const CONTENT_CHANGED = 'This release has changed since it was submitted for approval.'

/**
 * The approve 409s shown in the server's words, matched by their opening: content changed,
 * unreadable timing, and the two "approved, but not published" answers.
 */
const SHOWN_409: readonly string[] = [
  CONTENT_CHANGED,
  'This request\'s publishing time cannot be read',
  'The release was approved, but it could not be published',
  // The request read has been superseded.
  'This release was resubmitted since you opened it.',
  // Another decision got there first.
  'This release is no longer waiting for approval.',
]

export const isContentChanged = (detail: string | null): boolean =>
  detail?.startsWith(CONTENT_CHANGED) ?? false

export function decisionRefusalText(
  status: number | null,
  retryAfterMs: number | null,
  detail: string | null,
): string {
  switch (status) {
    case 400:
      return 'The wire could not accept this. Check the note, then try again. Nothing was sent.'
    case 403:
      return detail?.startsWith('You submitted')
        ? `${OWN_RELEASE_TEXT} Nothing was sent.`
        : 'Your account cannot do this right now. Nothing was sent.'
    case 401:
      return 'Your account cannot do this right now. Nothing was sent.'
    case 404:
      return 'This release is no longer waiting for you. Nothing was sent.'
    case 409:
      return detail !== null && SHOWN_409.some(opening => detail.startsWith(opening))
        ? detail
        : 'This release changed or was already decided. Nothing was sent. Check it below. If it '
          + 'still cannot be approved, return it to the author to submit again.'
    case 423:
    case 503:
      return 'Releasing is paused right now. Nothing was sent. Try again shortly.'
    case 429: {
      const s = retryAfterMs === null ? null : Math.max(1, Math.ceil(retryAfterMs / 1000))
      return 'You are sending decisions faster than the wire allows. Nothing was sent. '
        + (s === null ? 'Wait a few seconds, then try again.' : `Wait ${s} second${s === 1 ? '' : 's'}, then try again.`)
    }
    default:
      return 'The wire did not accept this. Nothing was sent.'
  }
}

const APPROVER_POST: Readonly<Record<string, string>> = {
  posted: 'Social post: posted from the organization\u2019s account.',
  scheduled: 'Social post: goes out when the embargo lifts.',
  skipped: 'Social post: skipped. The release is not affected.',
  failed: 'Social post: failed. The release is not affected.',
}

/** The approver's result lines. */
export function decisionText(
  decision: ApprovalDecisionDto,
  timeZone: string,
): readonly string[] {
  if (decision.decision === 'returned') return ['Returned to the author with your note.']
  const lead = decision.releaseState === 'scheduled' && decision.scheduledScenarioTime !== null
    ? `Approved. Embargoed until ${describeTime(decision.scheduledScenarioTime, timeZone)}.`
    : 'Approved. Released to the wire.'
  const post = APPROVER_POST[decision.pairedPost?.status ?? 'none']
  return [
    lead,
    ...(decision.embargoLapsed ? ['The embargo time had passed, so it went out now.'] : []),
    ...(post === undefined ? [] : [post]),
  ]
}

/** One line of the wire record. The return note is shown beside it, not inside it. */
export function auditText(entry: ReleaseAuditEntryDto, timeZone: string): string {
  const at = describeTime(entry.scenarioTime, timeZone)
  const by = entry.by === null ? '' : ` by ${entry.by.displayName}`
  switch (entry.kind) {
    case 'approval_requested': {
      const asked = entry.timing === null
        ? ''
        : ` (requested: ${requestedTimingText(entry.timing, timeZone)})`
      return `Submitted for approval${by}, ${at}${asked}`
    }
    case 'approved': return `Approved${by}, ${at}`
    case 'returned': return `Returned for revision${by}, ${at}`
    case 'embargo_cancelled': return `Embargo cancelled${by}, ${at}`
    case 'closed': return `Approval request closed, ${at}`
  }
}
