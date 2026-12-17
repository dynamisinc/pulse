/**
 * features/social/services/narrowLinkPreview.ts
 * ---------------------------------------------------------------------------
 * The ONE definition of how a wire link card becomes a participant-safe
 * `PostLinkPreview` (XC-002 defence in depth), shared by
 * `postService.toParticipantView`, `ownPostStore.narrowCreatedPost` and the
 * realtime `PostReceived` rebuild. The server sends a card only for a post that
 * shares a published in-sim content item (channels-foundation story 18, Gate-1
 * M-2); its `permalink` is that item's participant route.
 *
 * Rebuilt key by key, never spread, so a stray key on the wire never reaches a
 * view. A malformed card (no title or domain, a wrong-typed member) is DROPPED
 * as a whole (the post still renders, with its text). A `permalink` that is not
 * an in-sim route (`/{channel}/{outlet}/{slug}`) is dropped too, so no card can
 * link off the exercise host.
 *
 * A LEAF module (type-only imports) on purpose, like `narrowMedia`: `ownPostStore`
 * is reset by `core/auth/endSession`. Participant world - pure data, no UI.
 */

import type { PostLinkPreview } from '../types/post'

/** An in-sim content permalink: `/{channel}/{outletSlug}/{contentSlug}`, lower-case slugs. */
const IN_SIM_PERMALINK = /^\/[a-z]+\/[a-z0-9]+(?:-[a-z0-9]+)*\/[a-z0-9]+(?:-[a-z0-9]+)*$/

/** `value` when it is an in-sim content permalink, else `undefined`. */
export function inSimPermalink(value: unknown): string | undefined {
  return typeof value === 'string' && IN_SIM_PERMALINK.test(value) ? value : undefined
}

/**
 * Rebuilds a wire link card from its contract keys, or `undefined` when it is
 * absent or malformed. `null` optional members are treated as absent.
 */
export function narrowLinkPreview(value: unknown): PostLinkPreview | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const { title, domain, imageLabel, imageUrl, permalink } = value as Record<string, unknown>
  if (typeof title !== 'string' || title.length === 0) return undefined
  if (typeof domain !== 'string') return undefined
  if (imageLabel != null && typeof imageLabel !== 'string') return undefined
  if (imageUrl != null && typeof imageUrl !== 'string') return undefined
  const route = inSimPermalink(permalink)
  return {
    title,
    domain,
    ...(typeof imageLabel === 'string' ? { imageLabel } : {}),
    ...(typeof imageUrl === 'string' ? { imageUrl } : {}),
    ...(route !== undefined ? { permalink: route } : {}),
  }
}
