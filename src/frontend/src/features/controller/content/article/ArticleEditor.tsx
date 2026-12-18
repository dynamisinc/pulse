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

import {
  Component,
  Suspense,
  createElement,
  createRef,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCircleExclamation, faRotateRight } from '@fortawesome/free-solid-svg-icons'
import type { ContentKindEditorProps } from '../kindEditors'
import { ContentButton } from '../ContentButton'
import { EditorLoadError, createLazyForm, initialForm } from './articleFormLoader'

export const RELOAD_HINT = 'It still will not load. Reload the page to try again.'

interface LoadBoundaryProps {
  /** How many times Retry has been pressed for this editor. */
  readonly retries: number
  readonly onRetry: () => void
  readonly children: ReactNode
}

class LoadBoundary extends Component<LoadBoundaryProps, { readonly error: unknown }> {
  state: { readonly error: unknown } = { error: null }

  private readonly box = createRef<HTMLDivElement>()

  static getDerivedStateFromError(error: unknown) {
    return { error }
  }

  componentDidUpdate(_props: LoadBoundaryProps, previous: { readonly error: unknown }): void {
    // The message just appeared: move focus to it so a keyboard or screen-reader user finds it.
    if (previous.error === null && this.state.error !== null) this.box.current?.focus()
  }

  render() {
    const { error } = this.state
    if (error === null) return this.props.children
    // Not ours: let the shell's boundary show it.
    if (!(error instanceof EditorLoadError)) throw error
    return (
      <Box
        ref={this.box}
        tabIndex={-1}
        role="alert"
        data-testid="article-editor-load-failed"
        sx={{
          display: 'flex',
          gap: 1.5,
          alignItems: 'center',
          flexWrap: 'wrap',
          fontSize: 14,
          p: 1,
          outline: 'none',
        }}
      >
        <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" />
        Could not load the editor.
        {this.props.retries >= 2 ? <span data-testid="article-editor-reload">{RELOAD_HINT}</span> : null}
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

/** The Suspense fallback; after a Retry it takes focus (so it does not fall to <body>). */
function LoadingStatus({ focus }: { readonly focus: boolean }) {
  const ref = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (focus) ref.current?.focus()
  }, [focus])
  return (
    <Box
      ref={ref}
      tabIndex={-1}
      role="status"
      data-testid="article-editor-loading"
      sx={{ fontSize: 14, p: 1, outline: 'none' }}
    >
      Loading editor
    </Box>
  )
}

/** Mounts only once the form has resolved; hands focus to the editor region (after a Retry). */
function FocusRegion({ focus, region }: {
  readonly focus: boolean
  readonly region: RefObject<HTMLDivElement | null>
}) {
  useEffect(() => {
    if (focus) region.current?.focus()
  }, [focus, region])
  return null
}

export function ArticleEditor(props: ContentKindEditorProps) {
  // This instance's own component: the loaded form when one has loaded, else its own lazy. Retry
  // replaces it (a rejected `React.lazy` is cached for good).
  const [Form, setForm] = useState(initialForm)
  const [retries, setRetries] = useState(0)
  const region = useRef<HTMLDivElement | null>(null)
  return (
    <Box ref={region} tabIndex={-1} data-testid="article-editor-region" sx={{ outline: 'none' }}>
      <LoadBoundary
        retries={retries}
        onRetry={() => {
          setForm(createLazyForm)
          setRetries(value => value + 1)
        }}
      >
        <Suspense fallback={<LoadingStatus focus={retries > 0} />}>
          {createElement(Form, props)}
          <FocusRegion focus={retries > 0} region={region} />
        </Suspense>
      </LoadBoundary>
    </Box>
  )
}
