/**
 * features/press/pages/composePath.ts
 * The composer's address for a release (press-room story 07): `/press/compose` for a new one,
 * `/press/compose/{id}` once a draft exists. Story 09 links here from the author's wire row.
 */

export function composePath(releaseId: string | null): string {
  return releaseId === null ? '/press/compose' : `/press/compose/${encodeURIComponent(releaseId)}`
}

/**
 * The router `state` a draft-adoption navigation carries (the address follows the draft, nothing
 * moved).
 */
export const ADOPTED_DRAFT_STATE = { adoptedDraft: true } as const

export function isAdoptedDraft(state: unknown): boolean {
  return typeof state === 'object' && state !== null && (state as { adoptedDraft?: unknown }).adoptedDraft === true
}

/** The first save's own address change: REPLACE, `/press/compose` to `/press/compose/{id}`. */
export function isAdoptionOfOwnDraft(
  historyAction: string,
  currentPath: string,
  next: { pathname: string, state: unknown },
): boolean {
  const trim = (path: string) => path.replace(/\/+$/, '')
  const compose = composePath(null)
  const target = trim(next.pathname)
  return historyAction === 'REPLACE'
    && trim(currentPath) === compose
    && target.startsWith(`${compose}/`)
    && target.length > compose.length + 1
    && isAdoptedDraft(next.state)
}
