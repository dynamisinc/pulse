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

const GUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** Reverses the hex byte pairs of a group ("0100" becomes "0001"). */
function swapBytes(group: string): string {
  return (group.match(/../g) ?? []).reverse().join('')
}

/**
 * A Guid's SQL Server sort key. `uniqueidentifier` does NOT sort like its text. The last group is
 * the most significant, then the fourth; the first three groups are stored little-endian, so each
 * of those compares with its byte pairs reversed (checked on LocalDB: `01000000-0000-...` sorts
 * BEFORE `00000001-0000-...`). The server's tie-break (`OrderBy(SortOrder).ThenBy(Id)` in
 * `ReleaseKindDescriptor`) runs in SQL, so the client picks the same newsroom only by using this
 * key, compared with plain `<` (never `localeCompare`). A non-Guid id (the mock's) falls back to
 * its lowercased text.
 */
export function guidSqlSortKey(id: string): string {
  const lower = id.toLowerCase()
  if (!GUID_SHAPE.test(lower)) return lower
  const [g1, g2, g3, g4, g5] = lower.split('-') as [string, string, string, string, string]
  return `${g5}${g4}${swapBytes(g3)}${swapBytes(g2)}${swapBytes(g1)}`
}

/** Plain code-unit comparison of two sort keys. */
function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/**
 * The Wire Room as the client finds it. The client ALSO requires `parentOutletId === null`; the
 * server (`ReleaseKindDescriptor`) checks only the press channel and the slug. The slug is unique
 * per channel, so the two agree on real data; this is the stricter reading.
 */
function wireRoomOf(outlets: readonly StaffOutletDto[]): StaffOutletDto | undefined {
  return outlets.find(
    outlet => outlet.channelId === 'press' && outlet.slug === WIRE_ROOM_SLUG && outlet.parentOutletId === null,
  )
}

/** The Wire Room's name as the standard-outlet catalog creates it (`OutletDefaultsCatalog`). */
export const WIRE_ROOM_NAME = 'The Wire Room'

/**
 * `WIRE_ROOM_NAME` when the exercise has no Wire Room, else `null`: every newsroom hangs under it,
 * so without it no release can be filed and no newsroom created. Registered as the release's
 * `missingStandardOutlet`, so the shell offers to add it (`POST /api/outlets/defaults`).
 */
export function missingWireRoom(outlets: readonly StaffOutletDto[]): string | null {
  return wireRoomOf(outlets) === undefined ? WIRE_ROOM_NAME : null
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
      || compareKeys(guidSqlSortKey(a.id), guidSqlSortKey(b.id)))[0]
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

/**
 * An existing press child of The Wire Room paired with the org: an ENABLED one first (the
 * server's order), else a switched-off one. The caller must check `enabled` before using it.
 */
export function existingNewsroom(
  outlets: readonly StaffOutletDto[],
  orgPersonaId: string,
): StaffOutletDto | undefined {
  return newsroomFor(outlets, orgPersonaId) ?? pressChildrenOf(outlets, orgPersonaId)[0]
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

/**
 * Whether the form has a PDF upload or a newsroom create in flight. Readiness (draft only) reads it
 * here: a Publish while one runs would publish without what is about to land.
 */
let busyOwner: symbol | null = null

/**
 * Marks the form instance `token` busy (or not). The flag is module state because readiness only
 * receives the draft; one release form is expected per shell. The owner is recorded so a form that
 * unmounts (a remount on `draftEpoch`, a second editor) clears ONLY its own mark, never another
 * instance's.
 */
export function setReleaseBusy(token: symbol, busy: boolean): void {
  if (busy) busyOwner = token
  else if (busyOwner === token) busyOwner = null
}

export function isReleaseBusy(): boolean {
  return busyOwner !== null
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
