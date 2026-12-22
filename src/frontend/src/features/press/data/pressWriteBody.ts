/**
 * features/press/data/pressWriteBody.ts
 * ---------------------------------------------------------------------------
 * The release WRITE body as the composer sends it (press-room story 07, #743). Story 04's
 * contract (`ReleaseWriteRequest`, now merged) carries `images: [{ mediaId, alt }]`, so this is
 * the contract's own type; the alias keeps the data layer's imports stable.
 *
 * World: participant (data only). No React, no MUI.
 */

import type { ReleaseImageWriteDto, ReleaseWriteRequest } from '../contract'

/** One image on a write: the media id plus the alt text ('' = not yet described, never sent). */
export type PressImageInput = ReleaseImageWriteDto

/** The contract's write body. */
export type ReleaseWriteBody = ReleaseWriteRequest
