/**
 * features/press/data/pressKeys.ts
 * ---------------------------------------------------------------------------
 * React Query keys for the press author hooks. Every key is scoped by the
 * session's `exerciseId` so a cache entry can never be served under another
 * exercise (XC-001). The id is a KEY ONLY, never sent in a URL or body.
 *
 *   ['press', exerciseId, 'orgs']
 *   ['press', exerciseId, 'release', releaseId]
 *   ['press', exerciseId, 'drafts']               the wire's "Your drafts" (F3)
 *
 * World: participant (data only).
 */

export const pressRootKey = (exerciseId: string) => ['press', exerciseId] as const

export const pressOrgsKey = (exerciseId: string) => [...pressRootKey(exerciseId), 'orgs'] as const

export const pressReleaseKey = (exerciseId: string, releaseId: string) =>
  [...pressRootKey(exerciseId), 'release', releaseId] as const

export const pressDraftsKey = (exerciseId: string) =>
  [...pressRootKey(exerciseId), 'drafts'] as const
