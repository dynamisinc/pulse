/**
 * features/controller/content/editors/release/releaseFormLoader.ts
 * ---------------------------------------------------------------------------
 * The dynamic import of the release form chunk (press-room story 13). STAFF world, no UI. A seam in
 * its own file so `ReleaseEditor.tsx` exports only a component (fast refresh) and a test can make
 * the load fail, then succeed.
 */

import type { ContentKindEditorComponent } from '../../kindEditors'

export const releaseFormLoader = {
  load: (): Promise<{ default: ContentKindEditorComponent }> => import('./ReleaseForm'),
}
