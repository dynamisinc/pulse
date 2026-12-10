/**
 * features/controller/content/article/articleFormLoader.ts
 * ---------------------------------------------------------------------------
 * Loading the lazy form chunk (news-network story 17), kept apart from the component file. STAFF
 * world, no UI.
 *
 * A rejected `React.lazy` stays rejected for good, so each retry needs a NEW lazy component:
 * `lazyFormFor(attempt)` makes one per attempt number, at module level (a component must not be
 * created while rendering). `articleFormLoader.load` is the import itself, a seam so a test can
 * make
 * it fail and then succeed. A failure is re-raised as `EditorLoadError` so the boundary can tell a
 * chunk-load failure (its job) from an error thrown by the form (the shell's job).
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

const forms = new Map<number, LazyExoticComponent<ContentKindEditorComponent>>()

export function lazyFormFor(attempt: number): LazyExoticComponent<ContentKindEditorComponent> {
  const existing = forms.get(attempt)
  if (existing !== undefined) return existing
  const created = lazy(async () => {
    try {
      return await articleFormLoader.load()
    } catch (error) {
      throw new EditorLoadError(error)
    }
  })
  forms.set(attempt, created)
  return created
}

/** TEST-ONLY: forgets every created lazy so a suite sees a first load again. */
export function resetLazyFormsForTests(): void {
  forms.clear()
}
