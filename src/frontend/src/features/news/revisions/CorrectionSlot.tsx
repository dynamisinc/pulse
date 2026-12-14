/**
 * features/news/revisions/CorrectionSlot.tsx
 * ---------------------------------------------------------------------------
 * Slot 7 of the article page, the correction (news-network 08; NWS-013, D3-P4, D3-P1 slot 8):
 * every `revisions[]` entry of kind `correction`, oldest first, between the body and the
 * discussion footer. `ArticlePage` fixes WHERE; this fixes the semantics, identical in every
 * skin: a `<section role="note">` named "Corrections to this story".
 *
 * TWO RENDERINGS, ONE RULE (feature.md open question 1). A `correction` revision is visible
 * (this slot). A `silent_rewrite` has NO `revisions[]` entry (FC-1: it moves
 * `updatedScenarioTime` only), so this slot cannot show it and nothing else references it: the
 * new body and the head block's "Updated" stamp are all a reader gets. An `update` entry is the
 * stamp too, not a note. This slot reads `kind === 'correction'` only.
 *
 * NOTHING WHEN THERE ARE NONE. No corrections renders `null` (no empty section, no label).
 * The component stays MOUNTED though, so it can notice the first correction arriving live.
 *
 * LIVE REVISE. The foundation (`useContentItem`) refetches on `ContentRevised` and the page
 * re-renders in place with the new item (no remount, so scroll position and focus stay). This
 * slot remembers which correction numbers it has shown. The baseline is taken once the first
 * post-mount read has settled (`RevisionsSettled`) and announces NOTHING; a correction number it
 * has not seen announces "Correction added to this
 * story" ONCE through the news page's polite live region (`NewsPageContext.announce`; a
 * persistent region, so the FIRST correction on a story with none is spoken too). A silent
 * rewrite adds no number, so it announces nothing. (`LiveRegionAnnouncer` only says "N new
 * stories", so it is not used.)
 *
 * World: participant. Skin variables only; no COBRA, no MUI.
 */

import { useContext, useEffect, useMemo, useRef } from 'react'
import { useStableCallback } from './useStableCallback'
import { useRevisionsSettled } from './revisionsSettledContext'
import { NewsPageContext } from '../containers/newsPageContext'
import type { ArticleSlotProps } from '../article/articleTypes'
import { CorrectionNote } from './CorrectionNote'
import {
  CORRECTIONS_SECTION_NAME,
  CORRECTION_ANNOUNCEMENT,
  correctionsOf,
  newCorrectionNumbers,
} from './revisionModel'
import styles from './revisions.module.css'

export function CorrectionSlot({ item, skin }: ArticleSlotProps) {
  const corrections = useMemo(() => correctionsOf(item), [item])
  const announce = useStableCallback(useContext(NewsPageContext)?.announce)

  // `null` until the first SETTLED effect: that run is the baseline and says nothing. "Settled"
  // is the container's signal that the first read after mount has landed: a re-opened article
  // shows its cached copy first and the revalidation may add corrections made while the reader
  // was away, which is not "arriving while the page is open". A ref, not state: StrictMode's
  // double effect re-reads the same set and finds nothing new.
  const settled = useRevisionsSettled()
  const seen = useRef<Set<number> | null>(null)
  useEffect(() => {
    if (!settled) return
    if (seen.current === null) {
      seen.current = new Set(corrections.map(revision => revision.number))
      return
    }
    const fresh = newCorrectionNumbers(corrections, seen.current)
    if (fresh.length === 0) return
    for (const number of fresh) seen.current.add(number)
    announce(CORRECTION_ANNOUNCEMENT)
  }, [corrections, announce, settled])

  if (corrections.length === 0) return null
  return (
    <section
      className={styles.corrections}
      role="note"
      aria-label={CORRECTIONS_SECTION_NAME}
      data-correction-slot
    >
      <ol className={styles.list}>
        {corrections.map(revision => (
          <CorrectionNote key={revision.number} revision={revision} skin={skin} />
        ))}
      </ol>
    </section>
  )
}
