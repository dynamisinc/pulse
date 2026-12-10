/**
 * features/controller/content/article/articleFormLoader.ts
 * ---------------------------------------------------------------------------
 * Loading the lazy form chunk (news-network story 17), kept apart from the component file. STAFF
 * world, no UI.
 *
 * RULES. A rejected `React.lazy` stays rejected for good, so one must never be kept past its
 *   failure:
 *   - each `ArticleEditor` instance holds its OWN lazy (made by `createLazyForm`), and Retry
 *     makes a
 *     new one;
 *   - only a SUCCESSFULLY loaded module is shared between instances (`loadedForm`), so a later
 *     mount
 *     renders at once and, while nothing has loaded yet, always attempts a fresh import.
 * `articleFormLoader.load` is the import itself, a seam so a test can make it fail and then
 *   succeed.
 * A failure is re-raised as `EditorLoadError` so the boundary can tell a chunk-load failure (its
 * job) from an error thrown by the form (the shell's job).
 *
 * BROWSERS. A failed dynamic `import()` may be remembered per URL by the browser's module map until
 * the page reloads (engines differ), so a plain re-import after a replaced deploy can fail again.
 *   We
 * add no cache-busting hack: the failure message tells the controller to reload the page after a
 * second failed retry.
 */

import { lazy, type LazyExoticComponent } from 'react'
import type { ContentKindEditorComponent } from '../kindEditors'

/** Raised when the lazy chunk cannot be fetched. */
export class EditorLoadError extends Error {
  constructor(cause: unknown) {
    super('The article editor could not be loaded.', { cause })
    this.name = 'EditorLoadError'
  }
}

export const articleFormLoader = {
  load: (): Promise<{ default: ContentKindEditorComponent }> => import('./ArticleForm'),
}

/** The form once it has loaded successfully (never a failure). */
let loadedForm: ContentKindEditorComponent | null = null

/**
 * The component a NEW editor instance should start with: the loaded form itself when one has
 * loaded (no fallback flash), else a fresh lazy.
 */
export function initialForm(): ContentKindEditorComponent {
  return loadedForm ?? createLazyForm()
}

/** A new lazy form: resolves at once from `loadedForm`, else imports afresh. */
export function createLazyForm(): LazyExoticComponent<ContentKindEditorComponent> {
  return lazy(async () => {
    if (loadedForm !== null) return { default: loadedForm }
    try {
      const loaded = await articleFormLoader.load()
      loadedForm = loaded.default
      return loaded
    } catch (error) {
      throw new EditorLoadError(error)
    }
  })
}

/** TEST-ONLY: forgets the loaded module so a suite sees a first load again. */
export function resetLazyFormsForTests(): void {
  loadedForm = null
}
