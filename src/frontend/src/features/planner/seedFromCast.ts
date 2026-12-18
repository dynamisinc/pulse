/**
 * features/planner/seedFromCast.ts
 * ---------------------------------------------------------------------------
 * Pure helpers of the planner's "Seed from cast" flow (persona-management story 02, #54). STAFF
 * world, no React: the client-side PREVIEW (there is no dry-run route) and the lifecycle gate.
 */

import {
  SKIP_ALREADY_IN_EXERCISE,
  SKIP_TEMPLATE_ARCHIVED,
  type CastMember,
} from '@/features/personaLibrary/types/cast'

/** What seeding would do with one member. */
export interface SeedPreviewRow {
  readonly member: CastMember
  /** `undefined` = will create; otherwise the skip reason in words. */
  readonly skipReason: string | undefined
}

/**
 * Computes the preview from the cast's members and the exercise's persona handles (lower-cased;
 * archived personas included, as the server counts them). Order is the cast's. A member whose
 * template is archived is skipped for that reason even when its handle is taken (the server
 * checks the template first).
 */
export function previewSeed(
  members: readonly CastMember[],
  exerciseHandles: ReadonlySet<string>,
): SeedPreviewRow[] {
  return members.map(member => ({
    member,
    skipReason: member.archived
      ? SKIP_TEMPLATE_ARCHIVED
      : exerciseHandles.has(member.handle.toLowerCase())
        ? SKIP_ALREADY_IN_EXERCISE
        : undefined,
  }))
}

/** Lifecycle states in which a cast may be seeded (story 02, Tom's decision 3;
 * legacy `scheduled` is build to the server). */
const SEEDABLE_STATES: readonly string[] = ['build', 'scheduled', 'staged']

/** True while the exercise is in build or staged (legacy `scheduled` counts as build). Unknown
 * is false: callers that must fail closed (the History dialog) use this. */
export function isBuildOrStaged(status: string | undefined): boolean {
  return status !== undefined && SEEDABLE_STATES.includes(status)
}

/**
 * Why "Seed from cast" is unavailable, in words, or `undefined` when it is available. An unknown
 * state (no exercise scope: only in isolated tests) is left to the server, the authority.
 */
export function seedUnavailableReason(status: string | undefined): string | undefined {
  if (status === undefined || SEEDABLE_STATES.includes(status)) return undefined
  return 'Seeding from a cast is available while the exercise is in build or staged; this '
    + `exercise is ${status}. Add personas one at a time with New persona.`
}
