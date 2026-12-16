/**
 * features/weather/staff/model/heroMedia.ts
 * ---------------------------------------------------------------------------
 * The preview's hero imagery (weather-source story 11). STAFF world, pure.
 *
 * The draft only holds media ids and alt text; the preview needs a URL. It is resolved from the
 * staff library cache (an asset just picked or uploaded) or the saved item's own media, and passed
 * through the app's one safe-URL allow-list (`safeImageUrl`): an unsafe or unknown URL yields no
 * preview imagery, never a broken or hostile `src`. The result is a `ContentMediaDto` so the REAL
 * `ProductImagery` (story 07, with the EXERCISE watermark slot) draws it.
 */

import type { ChannelContentStaffDto, ContentMediaDto, ContentWriteRequest } from '@/features/channels/contract'
import { safeImageUrl } from '@/features/social/utils/safeImageUrl'

export interface LibraryAssetLike {
  readonly kind: 'image' | 'video'
  readonly url: string
  readonly posterUrl?: string
  readonly width?: number
  readonly height?: number
  readonly durationSec?: number
}

export function previewHero(
  draft: Pick<ContentWriteRequest, 'heroMediaId' | 'media'>,
  item: ChannelContentStaffDto | null,
  lookup: (id: string) => LibraryAssetLike | undefined,
): ContentMediaDto | null {
  const id = draft.heroMediaId
  if (id === null) return null
  const entry = draft.media.find(media => media.mediaId === id && media.role === 'hero')
  const alt = (entry?.alt ?? '').trim()
  if (alt === '') return null
  const asset = lookup(id)
  const saved = item?.media.find(media => media.id === id)
  const kind = asset?.kind ?? (saved?.kind === 'video' ? 'video' : saved?.kind === 'image' ? 'image' : null)
  const url = safeImageUrl(asset?.url ?? saved?.url)
  if (kind === null || url === undefined) return null
  return {
    id,
    kind,
    role: 'hero',
    url,
    posterUrl: safeImageUrl(asset?.posterUrl ?? saved?.posterUrl ?? undefined) ?? null,
    contentType: kind === 'video' ? 'video/mp4' : 'image/jpeg',
    width: asset?.width ?? saved?.width ?? null,
    height: asset?.height ?? saved?.height ?? null,
    durationSec: asset?.durationSec ?? saved?.durationSec ?? null,
    alt,
    caption: null,
  }
}
