/**
 * features/press/approval/approvalApi.ts
 * ---------------------------------------------------------------------------
 * The client of story 06's participant approval routes (press-room story 10; PRS-021), over the
 * shared axios client and the ONE press mock seam (`withPressMock`):
 *
 *   GET  /press/approvals                        the approver inbox
 *   GET  /press/approvals/{releaseId}            review: release, diff, audit
 *   POST /press/approvals/{releaseId}/approve    { confirmed: true, approvalId, version }
 *   POST /press/approvals/{releaseId}/return     { approvalId, note, version }
 *   GET  /press/releases/{id}/audit              the author org's trail
 *
 * A controller acting as approver uses exactly these (C-1): there is no staff route and no
 * role branch. No exercise id is ever sent (COR-001).
 *
 * World: participant (data only). No React.
 */

import { api } from '@/core/services/api'
import { PressApiError, PressContractError, retryAfterMsOf, statusOf } from '../data'
import { withPressMock } from '../mocks'
import {
  isApprovalDecision,
  isApprovalDetail,
  isApprovalInbox,
  isAuditTrail,
  type ApprovalDecisionDto,
  type ApprovalDetailDto,
  type ApprovalInboxDto,
  type ReleaseAuditEntryDto,
} from './approvalContract'

export class ApprovalActionError extends PressApiError {
  /**
   * The server's ProblemDetails `detail`. Matched only, except story 06's named approve 409s,
   * which its contract declares participant-safe and `approvalText` shows, as text (NFR-004).
   */
  readonly detail: string | null

  constructor(status: number | null, retryAfterMs: number | null, detail: string | null) {
    super('The approval request was refused.', status, retryAfterMs)
    this.name = 'ApprovalActionError'
    this.detail = detail
  }
}

function toError(error: unknown): PressApiError {
  if (error instanceof PressApiError) return error
  const data = (error as { response?: { data?: unknown } } | null)?.response?.data
  const detail = (data as { detail?: unknown } | null | undefined)?.detail
  return new ApprovalActionError(
    statusOf(error), retryAfterMsOf(error), typeof detail === 'string' ? detail : null,
  )
}

async function read<T>(
  url: string,
  guard: (body: unknown) => body is T,
  what: string,
  signal?: AbortSignal,
): Promise<T> {
  try {
    const { data } = await api.get<unknown>(url, withPressMock(signal ? { signal } : undefined))
    if (!guard(data)) throw new PressContractError(what)
    return data
  } catch (error) {
    throw toError(error)
  }
}

async function decide(url: string, body: object): Promise<ApprovalDecisionDto> {
  try {
    const { data } = await api.post<unknown>(url, body, withPressMock())
    if (!isApprovalDecision(data)) throw new PressContractError('decision')
    return data
  } catch (error) {
    throw toError(error)
  }
}

const approvalUrl = (releaseId: string) => `/press/approvals/${encodeURIComponent(releaseId)}`

export const fetchApprovalInbox = (signal?: AbortSignal): Promise<ApprovalInboxDto> =>
  read('/press/approvals', isApprovalInbox, 'approval list', signal)

export const fetchApprovalDetail = (
  releaseId: string,
  signal?: AbortSignal,
): Promise<ApprovalDetailDto> =>
  read(approvalUrl(releaseId), isApprovalDetail, 'release under review', signal)

export const fetchReleaseAudit = (
  releaseId: string,
  signal?: AbortSignal,
): Promise<readonly ReleaseAuditEntryDto[]> =>
  read(
    `/press/releases/${encodeURIComponent(releaseId)}/audit`, isAuditTrail, 'wire record', signal,
  )

/** `approvalId` is the request that was read (required): a superseded one is a 409. */
export const approveRelease = (releaseId: string, approvalId: string, version: number) =>
  decide(`${approvalUrl(releaseId)}/approve`, { confirmed: true, approvalId, version })

export const returnRelease = (
  releaseId: string,
  approvalId: string,
  note: string,
  version: number,
) => decide(`${approvalUrl(releaseId)}/return`, { approvalId, note, version })
