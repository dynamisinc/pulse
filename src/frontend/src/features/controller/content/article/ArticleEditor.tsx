/**
 * features/controller/content/article/ArticleEditor.tsx
 * ---------------------------------------------------------------------------
 * The component registered for the `article` kind (news-network story 17). STAFF world.
 *
 * WHY IT IS A STUB. The staff route registry imports surfaces statically, and this file is reached
 * from `/staff/content` -> `editors.ts` -> `registerArticleEditor.ts`, so it is in the app's main
 * bundle. Tiptap and ProseMirror are large and a participant's phone must never download them: the
 * real form (`ArticleForm.tsx`, which pulls in `BodyEditor` and `bodySchema`) is loaded with
 * `React.lazy` the first time an article opens. Registration and readiness (`articleModel`,
 * `registerArticleEditor`) import no Tiptap. The fallback is an accessible status line.
 *
 * LOADING CAN FAIL (offline; a deploy that replaced the hashed chunk files mid-session). A rejected
 * `import()` would throw during render and take the whole staff page down, and a rejected
 * `React.lazy` stays rejected, so: the load is wrapped to raise `EditorLoadError`, a boundary
 * shows "Could not load the editor." with a Retry button, and Retry re-creates the lazy component
 * (a fresh import). The boundary handles ONLY load failures; any other error from the form is
 * re-thrown to the shell's editor-slot boundary (`ContentEditorBoundary`).
 */

import { Component, Suspense, createElement, useState, type ReactNode } from 'react'
import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCircleExclamation, faRotateRight } from '@fortawesome/free-solid-svg-icons'
import type { ContentKindEditorProps } from '../kindEditors'
import { ContentButton } from '../ContentButton'
import { EditorLoadError, lazyFormFor } from './articleFormLoader'

interface LoadBoundaryProps {
  readonly onRetry: () => void
  readonly children: ReactNode
}

class LoadBoundary extends Component<LoadBoundaryProps, { readonly error: unknown }> {
  state: { readonly error: unknown } = { error: null }

  static getDerivedStateFromError(error: unknown) {
    return { error }
  }

  render() {
    const { error } = this.state
    if (error === null) return this.props.children
    // Not ours: let the shell's boundary show it.
    if (!(error instanceof EditorLoadError)) throw error
    return (
      <Box
        role="alert"
        data-testid="article-editor-load-failed"
        sx={{ display: 'flex', gap: 1.5, alignItems: 'center', flexWrap: 'wrap', fontSize: 14, p: 1 }}
      >
        <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" />
        Could not load the editor.
        <ContentButton
          label="Retry"
          icon={faRotateRight}
          testId="article-editor-retry"
          onClick={() => {
            this.setState({ error: null })
            this.props.onRetry()
          }}
        />
      </Box>
    )
  }
}

export function ArticleEditor(props: ContentKindEditorProps) {
  const [attempt, setAttempt] = useState(0)
  // A new lazy per attempt: a rejected `React.lazy` is cached for good (see articleFormLoader).
  return (
    <LoadBoundary onRetry={() => setAttempt(value => value + 1)}>
      <Suspense
        fallback={(
          <Box role="status" data-testid="article-editor-loading" sx={{ fontSize: 14, p: 1 }}>
            Loading editor
          </Box>
        )}
      >
        {createElement(lazyFormFor(attempt), props)}
      </Suspense>
    </LoadBoundary>
  )
}
