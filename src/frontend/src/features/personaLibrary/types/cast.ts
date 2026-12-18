/**
 * features/personaLibrary/types/cast.ts
 * ---------------------------------------------------------------------------
 * Wire types of the organization persona CASTS (persona-management story 02, #54; contract in
 * docs/features/persona-management/02-casts-and-seeding.md "Build decisions 2026-12-17"). STAFF
 * world, pure types. A cast is a named, ordered set of the organization's persona templates; it
 * seeds an exercise in one action (build / staged only).
 */

import type { AudienceBand, PersonaType } from '@/features/personas'

/** One row of `GET /api/staff/persona-casts` (archived last). */
export interface CastSummary {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly memberCount: number
  readonly archived: boolean
  readonly updatedAt?: string
}

/** A member of a cast: the template summary the detail route sends, in cast order. */
export interface CastMember {
  readonly id: string
  readonly displayName: string
  readonly handle: string
  readonly personaType: PersonaType
  readonly audienceBand: AudienceBand
  /** True when the TEMPLATE is archived (it will be skipped when seeding). */
  readonly archived: boolean
}

/** `GET /api/staff/persona-casts/{id}`: the cast plus its ordered members. */
export interface CastDetail extends CastSummary {
  readonly members: readonly CastMember[]
}

/** Create (`POST`) / patch (`PATCH`) body; `templateIds` replaces membership in the given order. */
export interface CastBody {
  readonly name?: string
  readonly description?: string
  readonly templateIds?: readonly string[]
}

/** Why a member was not created. The words the server sends and the preview shows. */
export const SKIP_ALREADY_IN_EXERCISE = 'already in this exercise'
export const SKIP_TEMPLATE_ARCHIVED = 'template archived'
export const SKIP_TEMPLATE_NOT_CREATED = 'template could not be created'

export interface SeedCreated {
  readonly personaId: string
  readonly handle: string
  readonly displayName: string
}

export interface SeedSkipped {
  readonly templateId: string
  readonly handle: string
  readonly reason: string
}

/** `POST /api/staff/personas/seed-cast` 200. */
export interface SeedResult {
  readonly created: readonly SeedCreated[]
  readonly skipped: readonly SeedSkipped[]
}
