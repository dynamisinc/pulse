/**
 * features/controller/avatarLibrary/types.ts
 * ---------------------------------------------------------------------------
 * The wire shape of the bundled avatar library (persona-management story 05, #57; COR-024).
 * STAFF world, pure data types.
 *
 *   GET /api/staff/avatar-library  ->  AvatarLibraryItem[]  (ordered by type, then label)
 *
 * `id` is `{personaType}/{slug}` and is the only thing the client ever sends back (to the copy
 * route, or as a template's `avatarLibraryId`). `url` is the bundled image's read URL, used only
 * as an `<img src>` thumbnail. The library is bundled and rights-cleared, so it is NOT exercise
 * data; a pick is COPIED into the exercise's media by the server and becomes an ordinary
 * exercise-scoped image (`MediaAssetView`) before any persona points at it.
 */

import type { PersonaType } from '@/features/personas'

export interface AvatarLibraryItem {
  /** `{personaType}/{slug}`, slug lower-case `[a-z0-9-]`. */
  readonly id: string
  readonly personaType: PersonaType
  /** `portrait` (a person) or `mark` (an organisation emblem): the server's word, kept as is. */
  readonly kind: string
  /** The human label shown under the thumbnail and used as the tile's accessible name. */
  readonly label: string
  /** The image's read URL (thumbnail only). */
  readonly url: string
}
