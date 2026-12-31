/**
 * features/controller/content/newDraftLink.ts
 * ---------------------------------------------------------------------------
 * The URL contract of "Add item at…" (weather story 12):
 * `/staff/content?new={kind}&at={ISO}&zone={slug}` opens a NEW draft of `kind` whose first Schedule
 * dialog offers the SCENARIO instant `at` (COR-053). Built by the weather timeline, read by
 * `ContentAuthoringRoute`. STAFF world, no UI.
 *
 * `zone` is optional and UNTRUSTED: here only its syntax is checked (a malformed one is dropped and
 * the rest of the link still applies). The kind editor pre-selects it only if it is in its own,
 * exercise-scoped zone list, and otherwise says nothing (XC-001). It is never used to fetch.
 *
 * Client-side only: nothing is sent to the server until the draft is saved and scheduled. Only the
 * weather kinds are accepted, and only while offered and with an editor; anything else is
 * `'invalid'`. Read the link after `./editors` has registered (the route imports it).
 */

import { isIsoScenarioTime, isSlug } from '@/features/channels/contract'
import { isContentKindOffered } from './contentVocabulary'
import { hasContentKindEditor } from './kindEditors'
import { CONTENT_AUTHORING_ROUTE } from './routeMeta'

export const NEW_DRAFT_LINK_KINDS = ['weather_product', 'forecast'] as const
export type NewDraftLinkKind = (typeof NEW_DRAFT_LINK_KINDS)[number]

export interface NewDraftRequest {
  readonly kind: NewDraftLinkKind
  /** A scenario instant (ISO). */
  readonly at: string
  /** A zone slug to start the draft on; syntax-checked only (see the header). */
  readonly zone?: string
}

/** A usable request, a link that cannot be used, or no link at all. */
export type NewDraftLink = NewDraftRequest | 'invalid' | null

/** The kinds a link can open now: offered, and with an editor registered. */
export function offeredNewDraftKinds(): NewDraftLinkKind[] {
  return NEW_DRAFT_LINK_KINDS.filter(
    kind => isContentKindOffered(kind) && hasContentKindEditor(kind),
  )
}

export function newDraftHref({ kind, at, zone }: NewDraftRequest): string {
  const href = `${CONTENT_AUTHORING_ROUTE.path}?new=${kind}&at=${encodeURIComponent(at)}`
  return zone === undefined ? href : `${href}&zone=${encodeURIComponent(zone)}`
}

export function readNewDraftLink(
  newParam: string | null,
  atParam: string | null,
  zoneParam: string | null = null,
): NewDraftLink {
  if (newParam === null && atParam === null) return null
  const kind = offeredNewDraftKinds().find(candidate => candidate === newParam)
  if (kind === undefined || !isIsoScenarioTime(atParam)) return 'invalid'
  return { kind, at: atParam, ...(isSlug(zoneParam) ? { zone: zoneParam } : {}) }
}
