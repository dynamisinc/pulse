/**
 * features/portal/modules/topStories/storyStill.ts
 * ---------------------------------------------------------------------------
 * The still picture a story card or lead draws from its hero, always 16:9 (the
 * portal crops; it never letterboxes). A video hero shows its poster only: the
 * portal never mounts a player, the article does. A document, or a video with no
 * poster, has no picture. `alt` stays as authored. Participant world; no UI.
 */

import type { ContentMediaDto } from '@/features/channels'

export function storyStill(hero: ContentMediaDto | null): ContentMediaDto | null {
  if (hero === null || hero.kind === 'document') return null
  const url = hero.kind === 'video' ? hero.posterUrl : hero.url
  if (url === null || url === '') return null
  // `ContentMedia` sizes its box from these, so they set the 16:9 crop.
  return { ...hero, kind: 'image', url, posterUrl: null, width: 1600, height: 900 }
}
