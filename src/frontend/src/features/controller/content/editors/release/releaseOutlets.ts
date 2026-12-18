/**
 * features/controller/content/editors/release/releaseOutlets.ts
 * ---------------------------------------------------------------------------
 * Which outlet a release is filed under (press-room story 13; `ReleaseKindDescriptor` R-P1
 * handoff). STAFF world, pure.
 *
 * A release is filed under its ORG'S NEWSROOM, never under The Wire Room: the newsroom is the
 * enabled press outlet that is a child of The Wire Room and paired with the org persona. The
 * server derives the same thing (`payload.org.outletId`); story 15 asserts that the two agree.
 */

import { WIRE_ROOM_SLUG } from '@/features/press/contract'
import type { StaffOutletDto } from '../../types'

/** The org's newsroom outlet, or `undefined` when it has none (or outlets have not loaded). */
export function newsroomFor(
  outlets: readonly StaffOutletDto[],
  orgPersonaId: string,
): StaffOutletDto | undefined {
  if (orgPersonaId === '') return undefined
  const wire = outlets.find(
    outlet => outlet.channelId === 'press' && outlet.slug === WIRE_ROOM_SLUG && outlet.parentOutletId === null,
  )
  if (wire === undefined) return undefined
  return outlets
    .filter(outlet => outlet.channelId === 'press'
      && outlet.enabled
      && outlet.parentOutletId === wire.id
      && outlet.pairedPersonaId === orgPersonaId)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id))[0]
}
