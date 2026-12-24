/**
 * features/controller/topStoriesBoard/reorderService.ts
 * ---------------------------------------------------------------------------
 * The one call the board needs that the authoring seam (`../content/contentService`) does not
 * have: F07's atomic featured reorder, `POST /api/content-items/feature/reorder`. STAFF world.
 *
 * The body is the channel's WHOLE featured order; every other featured item of the channel is
 * unfeatured by the server. No `exerciseId` and no acting human are sent (COR-001, COR-018).
 * Failures are the authoring seam's `ContentApiError`, so a 409 reads as `conflict`.
 */

import { api } from '@/core/services/api'
import { USE_MOCK_DATA } from '@/core/config/mockData'
import { translateContentError } from '../content/contentService'
import { mockReorderFeatured } from '../content/contentMock'
import { BOARD_CHANNEL } from './boardModel'

export async function reorderFeatured(ids: readonly string[]): Promise<void> {
  if (USE_MOCK_DATA) {
    await mockReorderFeatured(ids, BOARD_CHANNEL)
    return
  }
  try {
    await api.post<unknown>('/content-items/feature/reorder', { ids, channel: BOARD_CHANNEL })
  } catch (error) {
    throw translateContentError(error)
  }
}
