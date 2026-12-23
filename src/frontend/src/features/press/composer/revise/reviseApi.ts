/**
 * features/press/composer/revise/reviseApi.ts
 * ---------------------------------------------------------------------------
 * The client of story 05's `revise` verb (press-room story 11), twinned with
 * `ReleaseReviseRequest` / `ReleaseActionResultDto`:
 *
 *   POST /press/releases/{id}/revise   { note, fields: ReleaseWriteRequest }
 *
 * `kind` is never sent: the server reads its absence as `update`, the only kind a participant
 * may use (`correction` and `silent_rewrite` are staff levers). There is no retract call here
 * or anywhere in the participant client (Q6). `fields` is a PUT-replace whose `version` is the
 * concurrency token; a 409 carries the release as it is now.
 *
 * World: participant (data only). No React.
 */

import { api } from '@/core/services/api'
import { PressApiError, retryAfterMsOf, statusOf } from '../../data'
import type { ReleaseWriteBody } from '../../data/pressWriteBody'
import { withPressMock } from '../../mocks'
import {
  ReleaseActionError,
  readActionResult,
  type ReleaseActionResultDto,
} from '../publish/publishApi'
import { readReleaseAuthorDto } from '../../data'
import type { ReleaseAuthorDto } from '../../contract'

/** The server's cap on a revision note. */
export const REVISION_NOTE_MAX = 1000

export interface ReleaseReviseRequest {
  readonly note: string | null
  readonly fields: ReleaseWriteBody
}

function currentOf(error: unknown): ReleaseAuthorDto | null {
  const data = (error as { response?: { data?: { item?: unknown } } } | null)?.response?.data
  try {
    return readReleaseAuthorDto(data?.item)
  } catch {
    return null
  }
}

export async function reviseRelease(
  id: string,
  body: ReleaseReviseRequest,
): Promise<ReleaseActionResultDto> {
  try {
    const { data } = await api.post<unknown>(
      `/press/releases/${encodeURIComponent(id)}/revise`,
      body,
      withPressMock(),
    )
    return readActionResult(data)
  } catch (error) {
    if (error instanceof PressApiError) throw error
    const refused = new ReleaseActionError(
      statusOf(error), retryAfterMsOf(error), currentOf(error),
    )
    // The transport failure, for the shell's ended-exercise check (`isEndedRefusal`).
    refused.cause = error
    throw refused
  }
}
