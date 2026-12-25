/**
 * features/press/approval/approvalContract.ts
 * ---------------------------------------------------------------------------
 * The wire shapes of story 06's participant approval routes (press-room story 10, #746;
 * PRS-021, D4-007), the TS twin of `Features/Press/Approval/PressApprovalDtos.cs`, with
 * runtime guards: an out-of-shape answer fails closed. Extra keys are tolerated and never
 * rendered: the UI reads only the fields declared here (XC-002). Every time is SCENARIO time
 * (COR-053); there is no wall clock, human id or actor kind on a participant shape.
 *
 * World: participant (types only). No React.
 */

import {
  isContentMediaDto,
  isIsoScenarioTime,
  type ContentMediaDto,
} from '@/features/channels/contract'
import {
  isReleaseDocumentDto,
  isReleaseLetterheadDto,
  isReleaseParticipantPayload,
  isReleaseState,
  type ReleaseDocumentDto,
  type ReleaseLetterheadDto,
  type ReleaseParticipantPayloadDto,
  type ReleaseState,
} from '../contract'

export interface ApprovalPersonDto {
  readonly displayName: string
}

export interface ApprovalTimingDto {
  readonly action: 'publish' | 'schedule'
  readonly scheduledScenarioTime: string | null
  readonly crossPost: boolean
  /** The EXACT text the social post would carry (plain text), null without one. */
  readonly crossPostText: string | null
}

/** `closed`: closed another way. A participant answer never says why. */
export type ApprovalStatus = 'pending' | 'approved' | 'returned' | 'closed'

export interface ApprovalSummaryDto {
  readonly approvalId: string
  readonly releaseId: string
  readonly orgPersonaId: string
  readonly orgName: string
  readonly headline: string
  readonly status: ApprovalStatus
  readonly requestedBy: ApprovalPersonDto | null
  readonly requestedScenarioTime: string
  readonly timing: ApprovalTimingDto
  readonly crossPost: boolean
  readonly crossPostText: string | null
  readonly version: number
  readonly canApprove: boolean
}

export interface ApprovalNoticeDto {
  readonly id: string
  readonly kind: 'embargo_cancelled'
  readonly releaseId: string
  readonly orgName: string
  readonly headline: string
  readonly by: ApprovalPersonDto | null
  readonly scenarioTime: string
}

export interface ApprovalInboxDto {
  readonly pending: readonly ApprovalSummaryDto[]
  readonly notices: readonly ApprovalNoticeDto[]
  /** False: show no approvals UI at all. */
  readonly isApprover: boolean
}

export type AuditKind =
  | 'approval_requested' | 'approved' | 'returned' | 'embargo_cancelled'
  /** A request closed another way, neutral and with no actor. */
  | 'closed'

export interface ReleaseAuditEntryDto {
  readonly id: string
  readonly kind: AuditKind
  readonly by: ApprovalPersonDto | null
  readonly scenarioTime: string
  readonly note: string | null
  readonly timing: ApprovalTimingDto | null
}

export interface ApprovalReleaseDto {
  readonly id: string
  readonly state: ReleaseState
  readonly headline: string
  readonly bodyHtml: string
  readonly payload: ReleaseParticipantPayloadDto
  readonly media: readonly ContentMediaDto[]
  readonly version: number
  readonly letterhead: ReleaseLetterheadDto | null
}

export type DiffOp = 'equal' | 'removed' | 'added'

export interface DiffRunDto {
  readonly op: DiffOp
  readonly text: string
}

export interface TextChangeDto {
  readonly before: string | null
  readonly after: string | null
}

export type ContactField = 'name' | 'title' | 'phone' | 'email'

export interface ContactChangeDto extends TextChangeDto {
  readonly field: ContactField
}

export interface ReleaseDiffDto {
  readonly baseline: {
    /** `pending`: compared with what THIS request submitted (`contentChanged`). */
    readonly outcome: 'approved' | 'returned' | 'closed' | 'pending'
    readonly scenarioTime: string
  }
  readonly headline: TextChangeDto | null
  readonly dateline: TextChangeDto | null
  readonly contact: readonly ContactChangeDto[]
  readonly document: {
    readonly before: ReleaseDocumentDto | null
    readonly after: ReleaseDocumentDto | null
  } | null
  readonly bodyChanged: boolean
  readonly body: readonly DiffRunDto[]
}

export interface ApprovalDetailDto {
  readonly approval: ApprovalSummaryDto
  readonly release: ApprovalReleaseDto
  readonly diff: ReleaseDiffDto | null
  /** The release is no longer what this request submitted: it can only be returned. */
  readonly contentChanged: boolean
  readonly audit: readonly ReleaseAuditEntryDto[]
}

export interface ApprovalDecisionDto {
  readonly approvalId: string
  readonly releaseId: string
  readonly decision: 'approved' | 'returned'
  readonly scenarioTime: string
  readonly releaseState: ReleaseState
  readonly scheduledScenarioTime: string | null
  readonly embargoLapsed: boolean
  readonly pairedPost: { readonly status: string } | null
}

/** Story 06's cap on a return note, in code points. */
export const RETURN_NOTE_MAX = 2000

type Candidate = Record<string, unknown>

const rec = (v: unknown): Candidate | null =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Candidate) : null
const str = (v: unknown): v is string => typeof v === 'string'
const id = (v: unknown): v is string => typeof v === 'string' && v.length > 0
const nullableStr = (v: unknown) => v === null || str(v)
const oneOf = (v: unknown, list: readonly string[]) => str(v) && list.includes(v)
const arrayOf = (v: unknown, guard: (item: unknown) => boolean) =>
  Array.isArray(v) && v.every(guard)
const orNull = (v: unknown, guard: (item: unknown) => boolean) => v === null || guard(v)

const isPerson = (v: unknown) => id(rec(v)?.displayName)

const isTiming = (v: unknown) => {
  const c = rec(v)
  return !!c && oneOf(c.action, ['publish', 'schedule'])
    && orNull(c.scheduledScenarioTime, isIsoScenarioTime)
    && typeof c.crossPost === 'boolean' && nullableStr(c.crossPostText)
}

const isSummary = (v: unknown) => {
  const c = rec(v)
  return !!c && id(c.approvalId) && id(c.releaseId) && id(c.orgPersonaId) && str(c.orgName)
    && str(c.headline)
    && oneOf(c.status, ['pending', 'approved', 'returned', 'closed'])
    && orNull(c.requestedBy, isPerson) && isIsoScenarioTime(c.requestedScenarioTime)
    && isTiming(c.timing) && typeof c.crossPost === 'boolean' && nullableStr(c.crossPostText)
    && typeof c.version === 'number' && typeof c.canApprove === 'boolean'
}

const isNotice = (v: unknown) => {
  const c = rec(v)
  return !!c && id(c.id) && c.kind === 'embargo_cancelled' && id(c.releaseId) && str(c.orgName)
    && str(c.headline) && orNull(c.by, isPerson) && isIsoScenarioTime(c.scenarioTime)
}

export function isApprovalInbox(v: unknown): v is ApprovalInboxDto {
  const c = rec(v)
  return !!c && arrayOf(c.pending, isSummary) && arrayOf(c.notices, isNotice)
    && typeof c.isApprover === 'boolean'
}

const isAuditEntry = (v: unknown) => {
  const c = rec(v)
  return !!c && id(c.id)
    && oneOf(c.kind, ['approval_requested', 'approved', 'returned', 'embargo_cancelled', 'closed'])
    && orNull(c.by, isPerson) && isIsoScenarioTime(c.scenarioTime) && nullableStr(c.note)
    && orNull(c.timing, isTiming)
}

export function isAuditTrail(v: unknown): v is readonly ReleaseAuditEntryDto[] {
  return arrayOf(v, isAuditEntry)
}

const isRelease = (v: unknown) => {
  const c = rec(v)
  return !!c && id(c.id) && isReleaseState(c.state) && str(c.headline) && str(c.bodyHtml)
    && isReleaseParticipantPayload(c.payload) && arrayOf(c.media, isContentMediaDto)
    && typeof c.version === 'number' && orNull(c.letterhead, isReleaseLetterheadDto)
}

const isChange = (v: unknown) => {
  const c = rec(v)
  return !!c && nullableStr(c.before) && nullableStr(c.after)
}

const isContactChange = (v: unknown) =>
  isChange(v) && oneOf(rec(v)?.field, ['name', 'title', 'phone', 'email'])

const isDiff = (v: unknown) => {
  const c = rec(v)
  const baseline = rec(c?.baseline)
  const document = c?.document
  return !!c && !!baseline
    && oneOf(baseline.outcome, ['approved', 'returned', 'closed', 'pending'])
    && isIsoScenarioTime(baseline.scenarioTime)
    && orNull(c.headline, isChange) && orNull(c.dateline, isChange)
    && arrayOf(c.contact, isContactChange)
    && orNull(document, d => {
      const pair = rec(d)
      return !!pair && orNull(pair.before, isReleaseDocumentDto)
        && orNull(pair.after, isReleaseDocumentDto)
    })
    && typeof c.bodyChanged === 'boolean'
    && arrayOf(c.body, run => {
      const r = rec(run)
      return !!r && oneOf(r.op, ['equal', 'removed', 'added']) && str(r.text)
    })
}

export function isApprovalDetail(v: unknown): v is ApprovalDetailDto {
  const c = rec(v)
  return !!c && isSummary(c.approval) && isRelease(c.release) && orNull(c.diff, isDiff)
    && typeof c.contentChanged === 'boolean'
    && arrayOf(c.audit, isAuditEntry)
}

export function isApprovalDecision(v: unknown): v is ApprovalDecisionDto {
  const c = rec(v)
  return !!c && id(c.approvalId) && id(c.releaseId) && oneOf(c.decision, ['approved', 'returned'])
    && isIsoScenarioTime(c.scenarioTime) && isReleaseState(c.releaseState)
    && orNull(c.scheduledScenarioTime, isIsoScenarioTime) && typeof c.embargoLapsed === 'boolean'
    && orNull(c.pairedPost, p => str(rec(p)?.status))
}
