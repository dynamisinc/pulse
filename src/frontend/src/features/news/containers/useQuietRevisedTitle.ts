/**
 * features/news/containers/useQuietRevisedTitle.ts
 * ---------------------------------------------------------------------------
 * Whether the article page's title announcement should stay quiet (news-network 08, live
 * revise). `NewsPageTitle` speaks the title whenever it changes; a live revision can change the
 * headline of a story the reader is already on, and a SILENT rewrite must announce nothing (and
 * a correction announces its own sentence, not the new headline on top of it).
 *
 * Quiet means: the page has already announced this read status and it is still `found`. The
 * first title is spoken, and so is a change of STATUS (a live retraction becomes "This story is
 * no longer available"). State, not a ref read during render.
 * World: participant. No UI.
 */

import { useEffect, useState } from 'react'
import type { ContentItemStatus } from '@/features/channels'

export function useQuietRevisedTitle(status: ContentItemStatus): boolean {
  const [spoken, setSpoken] = useState<ContentItemStatus | null>(null)
  useEffect(() => {
    setSpoken(status)
  }, [status])
  return status === 'found' && spoken === 'found'
}
