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

/**
 * A Guid's SQL Server sort key. `uniqueidentifier` does NOT sort like its text: the last group is
 * the most significant, then the fourth, third, second and first. The server's tie-break
 * (`OrderBy(SortOrder).ThenBy(Id)` in `ReleaseKindDescriptor`) runs in SQL, so the client picks the
 * same newsroom only by using this key. A non-Guid id (the mock's) falls back to its text.
 */
export function guidSqlSortKey(id: string): string {
  const parts = id.toLowerCase().split('-')
  if (parts.length !== 5) return id.toLowerCase()
  const [g1, g2, g3, g4, g5] = parts
  return `${g5}${g4}${g3}${g2}${g1}`
}

function wireRoomOf(outlets: readonly StaffOutletDto[]): StaffOutletDto | undefined {
  return outlets.find(
    outlet => outlet.channelId === 'press' && outlet.slug === WIRE_ROOM_SLUG && outlet.parentOutletId === null,
  )
}

function pressChildrenOf(
  outlets: readonly StaffOutletDto[],
  orgPersonaId: string,
): StaffOutletDto[] {
  const wire = wireRoomOf(outlets)
  if (wire === undefined || orgPersonaId === '') return []
  return outlets.filter(outlet => outlet.channelId === 'press'
    && outlet.parentOutletId === wire.id
    && outlet.pairedPersonaId === orgPersonaId)
}

/**
 * The org's newsroom outlet (an enabled press child of The Wire Room paired with the org), or
 * `undefined` when it has none (or outlets have not loaded). Several: the server's rule, lowest
 * `SortOrder` then `Id` in SQL Server's Guid order.
 */
export function newsroomFor(
  outlets: readonly StaffOutletDto[],
  orgPersonaId: string,
): StaffOutletDto | undefined {
  return pressChildrenOf(outlets, orgPersonaId)
    .filter(outlet => outlet.enabled)
    .sort((a, b) => a.sortOrder - b.sortOrder
      || guidSqlSortKey(a.id).localeCompare(guidSqlSortKey(b.id)))[0]
}

/**
 * The org has a newsroom that is switched off. It cannot be filed under, and a second one must not
 * be created next to it: an administrator has to enable it.
 */
export function hasDisabledNewsroom(
  outlets: readonly StaffOutletDto[],
  orgPersonaId: string,
): boolean {
  const children = pressChildrenOf(outlets, orgPersonaId)
  return children.length > 0 && !children.some(outlet => outlet.enabled)
}

/** An existing press child of The Wire Room paired with the org (enabled or not), if any. */
export function existingNewsroom(
  outlets: readonly StaffOutletDto[],
  orgPersonaId: string,
): StaffOutletDto | undefined {
  return pressChildrenOf(outlets, orgPersonaId)[0]
}

/** How a draft's outlet relates to its org's newsroom. */
export type NewsroomFit = 'ok' | 'no-newsroom' | 'wrong-outlet'

/**
 * Whether `outletId` is the org's newsroom. The server never checks this (CR-001): an empty or
 * foreign outlet id would file a release issued as org B under org A's newsroom.
 */
export function newsroomFit(
  outlets: readonly StaffOutletDto[],
  orgPersonaId: string,
  outletId: string,
): NewsroomFit {
  const room = newsroomFor(outlets, orgPersonaId)
  if (room === undefined) return 'no-newsroom'
  return room.id === outletId ? 'ok' : 'wrong-outlet'
}

/**
 * The outlets the form last saw. `isReadyToPublish` receives only the draft, so it cannot read the
 * outlet list itself; the form publishes the list here (and `null` on unmount). While it is `null`
 * (outlets not loaded) the readiness check does not judge the fit.
 */
let knownOutlets: readonly StaffOutletDto[] | null = null

export function setKnownOutlets(outlets: readonly StaffOutletDto[] | null): void {
  knownOutlets = outlets
}

export function getKnownOutlets(): readonly StaffOutletDto[] | null {
  return knownOutlets
}

/** The slug a new newsroom takes: lowercase `[a-z0-9-]`, from the handle (else the name). */
export function newsroomSlug(
  handle: string,
  displayName: string,
  taken: ReadonlySet<string>,
  maxLength = 80,
): string {
  const slugify = (value: string) => value.toLowerCase().replace(/^@/, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  const stem = (slugify(handle) || slugify(displayName) || 'newsroom').slice(0, maxLength)
  if (!taken.has(stem)) return stem
  for (let n = 2; ; n += 1) {
    const suffix = `-${n}`
    const candidate = `${stem.slice(0, maxLength - suffix.length).replace(/-+$/, '')}${suffix}`
    if (!taken.has(candidate)) return candidate
  }
}
