/**
 * features/press/data/pressWriteBody.ts
 * ---------------------------------------------------------------------------
 * The release WRITE body as the composer sends it (press-room story 07, #743).
 *
 * Story 04 widens the contract's `ReleaseWriteRequest` with `images: [{ mediaId, alt }]`:
 * a NEW image is sent there with a non-empty alt, and `imageMediaIds` stays only for
 * images that are already attached. Until that lands in `features/press/contract/**`
 * (owned by story 04, so not edited here) this local type states the same shape, and
 * the orchestrator reconciles at merge: delete `PressImageInput` / `ReleaseWriteBody`
 * and use the contract's.
 *
 * World: participant (data only). No React, no MUI.
 */

import type { ReleaseWriteRequest } from '../contract'

/**
 * One image on a release: the media id plus the alt text the PIO wrote ('' = not yet described).
 */
export interface PressImageInput {
  readonly mediaId: string
  readonly alt: string
}

/** `ReleaseWriteRequest` plus story 04's `images`. */
export interface ReleaseWriteBody extends ReleaseWriteRequest {
  readonly images: readonly PressImageInput[]
}
