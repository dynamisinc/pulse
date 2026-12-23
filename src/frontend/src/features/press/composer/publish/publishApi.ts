/**
 * features/press/composer/publish/publishApi.ts
 * ---------------------------------------------------------------------------
 * The client of story 05's publish verbs (press-room story 08; PC-3), over the shared axios
 * client and the ONE press mock seam (`withPressMock`). The types twin
 * `Features/Press/Publishing/ReleasePublishDtos.cs`:
 *
 *   POST /press/releases/{id}/publish            { confirmed, version, crossPost? }
 *   POST /press/releases/{id}/schedule           { confirmed, version, scenarioTime, crossPost? }
 *   POST /press/releases/{id}/unschedule         { confirmed, version }
 *   POST /press/releases/{id}/crosspost-preview  (no body)
 *
 * 200 is done; 202 is a hold by the approval gate. A refusal is a `ReleaseActionError` that
 * carries the status, `Retry-After` and, on a 409, the release as it is now (`item`). No
 * exercise id is ever sent (COR-001).
 *
 * World: participant (data only). No React.
 */

import { api } from '@/core/services/api'
import { isLinkPreviewDto, type LinkPreviewDto } from '@/features/channels/contract'
import type { ReleaseAuthorDto } from '../../contract'
import { PressApiError, PressContractError, retryAfterMsOf, statusOf } from '../../data'
import { readReleaseAuthorDto } from '../../data'
import { withPressMock } from '../../mocks'

export type PairedPostStatus = 'none' | 'posted' | 'skipped' | 'failed' | 'scheduled'

export interface ReleasePairedPostStatusDto {
  readonly status: PairedPostStatus
  readonly message: string | null
}

export interface ReleaseActionResultDto {
  readonly release: ReleaseAuthorDto
  readonly pairedPost: ReleasePairedPostStatusDto | null
  readonly approvalId: string | null
  readonly approversNotified: number | null
}

/** The link card the cross-post would carry, plus the handle it would post as. */
export interface ReleaseCrossPostPreviewDto extends LinkPreviewDto {
  readonly handle: string | null
}

/** A cross-post decision; `text: null` posts the headline. Omitted means no post. */
export interface ReleaseCrossPostRequest {
  readonly text: string | null
}

export interface ReleasePublishRequest {
  readonly confirmed: true
  readonly version: number
  readonly crossPost: ReleaseCrossPostRequest | null
}

export interface ReleaseScheduleRequest extends ReleasePublishRequest {
  /** ISO-8601 scenario time with an offset. */
  readonly scenarioTime: string
}

export interface ReleaseUnscheduleRequest {
  readonly confirmed: true
  readonly version: number
}

export interface ReleaseActionResponse extends ReleaseActionResultDto {
  /** True for a 202: the approval gate holds the release. */
  readonly held: boolean
}

export class ReleaseActionError extends PressApiError {
  readonly current: ReleaseAuthorDto | null

  /** The server's ProblemDetails `detail`: only ever MATCHED, never shown (NFR-004). */
  readonly detail: string | null

  constructor(
    status: number | null,
    retryAfterMs: number | null,
    current: ReleaseAuthorDto | null,
    detail: string | null = null,
  ) {
    super('The release action was refused.', status, retryAfterMs)
    this.name = 'ReleaseActionError'
    this.current = current
    this.detail = detail
  }
}

const PAIRED_STATUSES: readonly string[] = ['none', 'posted', 'skipped', 'failed', 'scheduled']

type Candidate = Record<string, unknown>

function asRecord(value: unknown): Candidate | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Candidate)
    : null
}

function readPairedPost(value: unknown): ReleasePairedPostStatusDto | null {
  if (value === null || value === undefined) return null
  const record = asRecord(value)
  if (
    record === null || typeof record.status !== 'string'
    || !PAIRED_STATUSES.includes(record.status)
  ) {
    throw new PressContractError('social post status')
  }
  return {
    status: record.status as PairedPostStatus,
    message: typeof record.message === 'string' ? record.message : null,
  }
}

export function readActionResult(body: unknown): ReleaseActionResultDto {
  const record = asRecord(body)
  if (record === null) throw new PressContractError('release result')
  return {
    release: readReleaseAuthorDto(record.release),
    pairedPost: readPairedPost(record.pairedPost),
    approvalId: typeof record.approvalId === 'string' ? record.approvalId : null,
    approversNotified: typeof record.approversNotified === 'number' ? record.approversNotified : null,
  }
}

function currentOf(error: unknown): ReleaseAuthorDto | null {
  const data = (error as { response?: { data?: unknown } } | null)?.response?.data
  try {
    return readReleaseAuthorDto(asRecord(data)?.item)
  } catch {
    return null
  }
}

function detailOf(error: unknown): string | null {
  const data = (error as { response?: { data?: unknown } } | null)?.response?.data
  const detail = asRecord(data)?.detail
  return typeof detail === 'string' ? detail : null
}

const releaseUrl = (id: string, verb: string) =>
  `/press/releases/${encodeURIComponent(id)}/${verb}`

async function send(id: string, verb: string, body: object): Promise<ReleaseActionResponse> {
  try {
    const response = await api.post<unknown>(releaseUrl(id, verb), body, withPressMock())
    return { ...readActionResult(response.data), held: response.status === 202 }
  } catch (error) {
    if (error instanceof PressApiError) throw error
    throw new ReleaseActionError(
      statusOf(error), retryAfterMsOf(error), currentOf(error), detailOf(error),
    )
  }
}

export const publishRelease = (id: string, body: ReleasePublishRequest) => send(id, 'publish', body)
export const scheduleRelease = (id: string, body: ReleaseScheduleRequest) => send(id, 'schedule', body)
export const unscheduleRelease = (id: string, body: ReleaseUnscheduleRequest) =>
  send(id, 'unschedule', body)

export async function fetchCrossPostPreview(
  id: string,
  signal?: AbortSignal,
): Promise<ReleaseCrossPostPreviewDto> {
  try {
    const { data } = await api.post<unknown>(
      releaseUrl(id, 'crosspost-preview'),
      undefined,
      withPressMock(signal ? { signal } : undefined),
    )
    const handle = asRecord(data)?.handle
    if (!isLinkPreviewDto(data)) throw new PressContractError('link card')
    return { ...data, handle: typeof handle === 'string' ? handle : null }
  } catch (error) {
    if (error instanceof PressApiError) throw error
    throw new ReleaseActionError(statusOf(error), retryAfterMsOf(error), null)
  }
}
