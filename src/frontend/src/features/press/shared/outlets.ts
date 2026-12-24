/**
 * features/press/shared/outlets.ts
 * ---------------------------------------------------------------------------
 * What the press pages read off the F06/F15 outlet list (press-room story 09): The Wire Room
 * (the root press outlet), the org newsrooms under it, and each org's letterhead address from
 * the outlet's `ext.press` skin override. Pure. World: participant.
 */

import type { OutletDto, OutletRefDto } from '@/features/channels/contract'
import { WIRE_ROOM_SLUG } from '../contract/vocabulary'

/** The minimum an `OutletSkinScope` reads. */
export type SkinnedOutlet = Pick<OutletDto, 'slug' | 'skinKey' | 'skinOverrides'>

export const WIRE_ROOM_FALLBACK: SkinnedOutlet = {
  slug: WIRE_ROOM_SLUG,
  skinKey: 'wire-room',
  skinOverrides: null,
}

export function wireRoomOf(outlets: readonly OutletDto[]): SkinnedOutlet {
  return outlets.find(o => o.slug === WIRE_ROOM_SLUG) ?? WIRE_ROOM_FALLBACK
}

/** Press path segments: an org slugged so would only ever open that page, not its newsroom. */
const RESERVED_SLUGS: ReadonlySet<string> = new Set(['compose', 'approvals'])

/** The org newsrooms: every press outlet under another one, by name, minus a reserved slug. */
export function newsroomsOf(outlets: readonly OutletDto[]): readonly OutletDto[] {
  return outlets
    .filter(o => o.channelId === 'press' && o.parentOutletId !== null
      && !RESERVED_SLUGS.has(o.slug))
    .sort((a, b) => a.name.localeCompare(b.name, 'en'))
}

/** The outlet an item was filed under (by id), else a neutral wire-room stand-in. */
export function skinnedOutletFor(
  outlets: readonly OutletDto[],
  ref: OutletRefDto,
): SkinnedOutlet & { readonly logo: OutletDto['logo'] } {
  const known = outlets.find(o => o.id === ref.id)
  return known ?? { slug: ref.slug, skinKey: ref.skinKey, skinOverrides: null, logo: null }
}

export function letterheadAddressOf(outlet: Pick<OutletDto, 'skinOverrides'>): string | null {
  const ext = (outlet.skinOverrides as { ext?: { press?: Record<string, unknown> } } | null)?.ext
  const address = ext?.press?.letterheadAddress
  return typeof address === 'string' && address.trim() !== '' ? address : null
}
