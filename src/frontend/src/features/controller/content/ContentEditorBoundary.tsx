/**
 * features/controller/content/ContentEditorBoundary.tsx
 * ---------------------------------------------------------------------------
 * An error boundary around the KIND-EDITOR SLOT only (news-network story 17 review). STAFF world.
 *
 * WHY. A kind editor is channel code the shell does not own. Before this, any throw inside one (a
 * render error, an effect, a library crash) went up to the app's root boundary, which treated it
 *   as a
 * failed routing decision and sent the controller to /login, costing them the page that holds
 * Retract. Now the editor slot fails alone: the message "The editor failed. Your changes up to that
 * point are kept." and a Retry button stand where the editor was, and the rest of the view (status,
 * Publish / Schedule / Retract / Restore, back to list) stays mounted and usable.
 *
 * WHAT "KEPT" MEANS. Edits reach the draft only through the editor's `onChange`, so an unmounted
 * editor cannot send anything new, but what it reported before it failed is still in the shell's
 * draft and still autosaves. Retry REMOUNTS the editor from that current draft. The error is logged
 * with `console.error` once, and its message is never shown. `resetKey` (item id + draft epoch)
 * clears a failed state when the shell moves to another item or replaces the draft.
 *
 * FOCUS. When the message appears it takes focus (`tabIndex={-1}`, `role="alert"`); after Retry
 * focus moves to the slot wrapper, so it never drops to <body>, and is then left alone.
 */

import { Component, Fragment, createRef, type ReactNode } from 'react'
import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCircleExclamation, faRotateRight } from '@fortawesome/free-solid-svg-icons'
import { ContentButton } from './ContentButton'

export interface ContentEditorBoundaryProps {
  /**
   * Identifies what the editor is showing (item id + draft epoch). When it changes, a failed state
   * is cleared. A healthy editor is NOT remounted by it.
   */
  readonly resetKey: string
  readonly children: ReactNode
}

interface BoundaryState {
  readonly failed: boolean
  /** Bumped by Retry so the children remount. */
  readonly attempt: number
  readonly resetKey: string
}

export const EDITOR_FAILED_MESSAGE = 'The editor failed. Your changes up to that point are kept.'

export class ContentEditorBoundary extends Component<ContentEditorBoundaryProps, BoundaryState> {
  state: BoundaryState = { failed: false, attempt: 0, resetKey: this.props.resetKey }

  static getDerivedStateFromError(): Partial<BoundaryState> {
    return { failed: true }
  }

  static getDerivedStateFromProps(
    props: ContentEditorBoundaryProps,
    state: BoundaryState,
  ): Partial<BoundaryState> | null {
    return props.resetKey === state.resetKey
      ? null
      : {
        resetKey: props.resetKey,
        failed: false,
        attempt: state.failed ? state.attempt + 1 : state.attempt,
      }
  }

  private readonly message = createRef<HTMLDivElement>()
  private readonly slot = createRef<HTMLDivElement>()

  componentDidMount(): void {
    // A child that throws on the very first render commits as a mount, not an update.
    if (this.state.failed) this.message.current?.focus()
  }

  componentDidUpdate(_props: ContentEditorBoundaryProps, previous: BoundaryState): void {
    if (!previous.failed && this.state.failed) this.message.current?.focus()
    // Retry: the message (which had focus) is gone; keep focus in the slot, not on <body>.
    if (previous.failed && !this.state.failed && previous.resetKey === this.state.resetKey) {
      this.slot.current?.focus()
    }
  }

  componentDidCatch(error: unknown): void {
    console.error('The content editor failed to render.', error)
  }

  render() {
    if (this.state.failed) {
      return (
        <Box
          ref={this.message}
          tabIndex={-1}
          role="alert"
          data-testid="editor-failed"
          sx={{
            display: 'flex',
            gap: 1.5,
            alignItems: 'center',
            flexWrap: 'wrap',
            border: '1px solid',
            borderColor: 'error.main',
            borderRadius: '6px',
            p: 1.5,
            fontSize: 14,
            outline: 'none',
          }}
        >
          <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" />
          {EDITOR_FAILED_MESSAGE}
          <ContentButton
            label="Retry"
            icon={faRotateRight}
            testId="editor-retry"
            onClick={() => this.setState(state => ({ failed: false, attempt: state.attempt + 1 }))}
          />
        </Box>
      )
    }
    return (
      <Box ref={this.slot} tabIndex={-1} data-testid="editor-slot" sx={{ outline: 'none' }}>
        <Fragment key={this.state.attempt}>{this.props.children}</Fragment>
      </Box>
    )
  }
}
