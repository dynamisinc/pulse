/**
 * features/press/composer/revise/revisePath.ts
 * The revise sheet's address (press-room story 11): `/press/compose/{id}/revise`. A separate
 * route, so publishing from the composer never turns its own sheet into revise mode.
 * World: participant.
 */

import { composePath } from '../../pages/composePath'

export function revisePath(releaseId: string): string {
  return `${composePath(releaseId)}/revise`
}

/** Router `state` on the release page a confirmed revise lands on (it is announced there). */
export const RELEASE_UPDATED_STATE = { releaseUpdated: true } as const

export function isReleaseUpdatedState(state: unknown): boolean {
  return typeof state === 'object' && state !== null
    && (state as { releaseUpdated?: unknown }).releaseUpdated === true
}
