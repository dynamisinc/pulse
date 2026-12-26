/**
 * features/controller/portalSetup/types.ts
 * ---------------------------------------------------------------------------
 * The failure shape of the portal setup service (exercise-portal story 16). The wire shapes
 * themselves are PC-3's, imported from `@/features/portal/contract` (world: both, types and
 * guards only), never re-declared here. STAFF world.
 */

import type { PortalResourceStaffDto } from '@/features/portal/contract'

/**
 * A staff resource row as this console reads it. `mediaAssetId` is the STORED attachment id,
 * present even when `media` could not be signed. The API does not send it yet (story 04); a
 * separate backend change adds it, with the PC-3 type and golden file. Optional until then.
 */
export type StaffResource = PortalResourceStaffDto & { readonly mediaAssetId?: string | null }

export type PortalSetupErrorKind =
  | 'invalid'
  | 'conflict'
  | 'notFound'
  | 'forbidden'
  | 'unauthorized'
  | 'failed'

export class PortalSetupError extends Error {
  readonly kind: PortalSetupErrorKind

  /** The server's ProblemDetails `detail`, when it sent one. */
  readonly detail: string | undefined

  constructor(kind: PortalSetupErrorKind, message: string, detail?: string) {
    super(message)
    this.detail = detail
    this.name = 'PortalSetupError'
    this.kind = kind
  }
}

/** The readable text of any thrown value. */
export function messageOf(error: unknown): string {
  return error instanceof PortalSetupError ? error.message : 'Something went wrong. Try again.'
}

/** True for a stale `version` (409). */
export function isConflict(error: unknown): boolean {
  return error instanceof PortalSetupError && error.kind === 'conflict'
}

/** The answer of `POST /portal/filler/seed` (story 21); `published + scheduled = created`. */
export interface FillerSeedResult {
  readonly created: number
  readonly skipped: number
  readonly published: number
  readonly scheduled: number
}
