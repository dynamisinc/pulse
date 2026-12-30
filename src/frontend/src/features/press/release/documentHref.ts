/**
 * features/press/release/documentHref.ts
 * ---------------------------------------------------------------------------
 * The release document's signed URL from the item's media, if it is there and SAFE (NFR-004),
 * else undefined. One rule for the participant release page (`AttachmentBlock`) and the
 * approver's review page, so an unsafe URL never becomes a link on either.
 *
 * World: participant (data only). No UI.
 */

import { resolveSafeMediaUrl } from '@/core/media/player'
import type { ContentMediaDto } from '@/features/channels/contract'
import type { ReleaseDocumentDto } from '../contract'

export function safeDocumentHref(
  file: ReleaseDocumentDto,
  media: readonly ContentMediaDto[],
): string | undefined {
  const entry = media.find(m => m.kind === 'document' && m.id === file.mediaId)
  return entry === undefined ? undefined : resolveSafeMediaUrl(entry.url)
}
