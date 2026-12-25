/**
 * features/press/composer/revise/versionApi.ts
 * ---------------------------------------------------------------------------
 * One earlier version of a release (press-room story 11):
 *
 *   GET /press/releases/{id}/revisions/{number}
 *
 * The wording revision `number` REPLACED, for members of the publishing org only; anyone else
 * gets the one bare 404. The body is guarded here and still rendered only through
 * `SanitizedBody` (NFR-004).
 *
 * World: participant (data only). No React.
 */

import { api } from '@/core/services/api'
import { isReleaseRevisionVersionDto, type ReleaseRevisionVersionDto } from '../../contract'
import { PressApiError, PressContractError, statusOf } from '../../data'
import { withPressMock } from '../../mocks'

export async function fetchRevisionVersion(
  releaseId: string,
  number: number,
  signal?: AbortSignal,
): Promise<ReleaseRevisionVersionDto> {
  try {
    const { data } = await api.get<unknown>(
      `/press/releases/${encodeURIComponent(releaseId)}/revisions/${number}`,
      withPressMock(signal ? { signal } : undefined),
    )
    if (!isReleaseRevisionVersionDto(data)) throw new PressContractError('earlier version')
    return data
  } catch (error) {
    if (error instanceof PressApiError) throw error
    throw new PressApiError('The earlier version could not be loaded.', statusOf(error))
  }
}
