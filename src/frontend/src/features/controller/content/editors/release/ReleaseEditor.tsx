/**
 * features/controller/content/editors/release/ReleaseEditor.tsx
 * ---------------------------------------------------------------------------
 * The component registered for the `release` kind (press-room story 13). STAFF world.
 *
 * A STUB THAT LOADS THE FORM. This file is in the staff app's main bundle (reached from
 * `/staff/content` -> `editors.ts` -> `registerReleaseEditor.ts`); the real form (`ReleaseForm.tsx`,
 * which pulls in Tiptap through the article `BodyEditor`) is a separate chunk fetched with
 * `React.lazy` the first time a release opens. A load can fail (offline, or a deploy replaced the
 * hashed chunk): the boundary below shows "Could not load the editor." with a Retry that builds a
 * FRESH lazy (a rejected `React.lazy` stays rejected). Any other error is re-thrown to the shell's
 * own editor-slot boundary.
 */

import { Component, Suspense, lazy, useState, type ReactNode } from 'react'
import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCircleExclamation, faRotateRight } from '@fortawesome/free-solid-svg-icons'
import type { ContentKindEditorComponent, ContentKindEditorProps } from '../../kindEditors'
import { ContentButton } from '../../ContentButton'

class FormLoadError extends Error {
  constructor(cause: unknown) {
    super('The release editor could not be loaded.', { cause })
    this.name = 'FormLoadError'
  }
}

/** The import itself: a seam so a test can make it fail, then succeed. */
export const releaseFormLoader = {
  load: (): Promise<{ default: ContentKindEditorComponent }> => import('./ReleaseForm'),
}

function createLazyForm() {
  return lazy(async () => {
    try {
      return await releaseFormLoader.load()
    } catch (error) {
      throw new FormLoadError(error)
    }
  })
}

interface BoundaryProps {
  readonly onRetry: () => void
  readonly children: ReactNode
}

class LoadBoundary extends Component<BoundaryProps, { readonly error: unknown }> {
  state: { readonly error: unknown } = { error: null }

  static getDerivedStateFromError(error: unknown) {
    return { error }
  }

  render() {
    const { error } = this.state
    if (error === null) return this.props.children
    if (!(error instanceof FormLoadError)) throw error
    return (
      <Box
        role="alert"
        data-testid="release-editor-load-failed"
        sx={{ display: 'flex', gap: 1.5, alignItems: 'center', flexWrap: 'wrap', fontSize: 14, p: 1 }}
      >
        <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" />
        Could not load the editor.
        <ContentButton
          label="Retry"
          icon={faRotateRight}
          testId="release-editor-retry"
          onClick={() => {
            this.setState({ error: null })
            this.props.onRetry()
          }}
        />
      </Box>
    )
  }
}

export function ReleaseEditor(props: ContentKindEditorProps) {
  const [Form, setForm] = useState(createLazyForm)
  return (
    <LoadBoundary onRetry={() => setForm(createLazyForm)}>
      <Suspense
        fallback={<Box role="status" data-testid="release-editor-loading" sx={{ fontSize: 14, p: 1 }}>Loading editor</Box>}
      >
        <Form {...props} />
      </Suspense>
    </LoadBoundary>
  )
}
