/**
 * features/press/pages/composePath.ts
 * The composer's address for a release (press-room story 07): `/press/compose` for a new one,
 * `/press/compose/{id}` once a draft exists. Story 09 links here from the author's wire row.
 */

export function composePath(releaseId: string | null): string {
  return releaseId === null ? '/press/compose' : `/press/compose/${encodeURIComponent(releaseId)}`
}
