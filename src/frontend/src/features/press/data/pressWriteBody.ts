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

/** Makes the listed keys non-nullable (the composer must never send them as null). */
type Required_<T, K extends keyof T> = Omit<T, K> & { readonly [P in K]-?: NonNullable<T[P]> }

/** One image on a write: the media id plus the alt text ('' = not yet described, never sent). */
export type PressImageInput = Required_<ReleaseImageWriteDto, 'mediaId' | 'alt'>

/** The contract's write body. */
export type ReleaseWriteBody = Omit<
  Required_<ReleaseWriteRequest, 'orgPersonaId' | 'headline' | 'bodyHtml'>,
  'images'
> & { readonly images: readonly PressImageInput[] }
