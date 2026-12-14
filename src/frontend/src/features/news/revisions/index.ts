/**
 * features/news/revisions: news-network 08. The visible correction (slot 7), and the retraction
 * tombstone beneath the page's own `h1`. The "Updated" stamp is NOT here: the head block already
 * renders it through `ScenarioDateline` (see `CorrectionSlot`'s header).
 */

export { CorrectionSlot } from './CorrectionSlot'
export { CorrectionNote } from './CorrectionNote'
export type { CorrectionNoteProps } from './CorrectionNote'
export { RetractedTombstone } from './RetractedTombstone'
export {
  CORRECTION_ANNOUNCEMENT,
  CORRECTIONS_SECTION_NAME,
  correctionsOf,
} from './revisionModel'
export { RevisionsSettledProvider } from './RevisionsSettled'
export { useSettledSinceMount } from './revisionsSettledContext'
