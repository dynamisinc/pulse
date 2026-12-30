/**
 * features/controller/content/editors/release/registerReleaseEditor.ts
 * ---------------------------------------------------------------------------
 * Registers the release editor with the authoring shell (press-room story 13, #749). Imported once,
 * for its side effect, from `../../editors.ts` (the orchestrator-owned seam). STAFF world, no UI.
 *
 *  - `ownsOutlet`: a release is filed under the CHOSEN ORG'S NEWSROOM, so the editor sets the
 *    outlet (`onOutletChange`) and the shell shows it as text instead of its own select.
 *  - `missingStandardOutlet`: with no Wire Room there is no newsroom to file under and none can be
 *    created, so the shell offers a controller one click to add it (`missingWireRoom`).
 *  - `isReadyToPublish`: a headline and an organization at minimum (a headline-only release is
 *    allowed, Q-23); see `releaseModel.releaseReadiness`.
 *  - `ownsDeliveryOptions` is NOT set: a release uses the shell's generic
 *    alert / paired-post block.
 *  - No `suggestAlert`: the descriptor's `DefaultAlertMapping` is null.
 */

import { registerContentKindEditor } from '../../kindEditors'
import { ReleaseEditor } from './ReleaseEditor'
import { releaseReadiness } from './releaseModel'
import { missingWireRoom } from './releaseOutlets'

registerContentKindEditor('release', ReleaseEditor, {
  ownsOutlet: true,
  missingStandardOutlet: missingWireRoom,
  isReadyToPublish: releaseReadiness,
})
