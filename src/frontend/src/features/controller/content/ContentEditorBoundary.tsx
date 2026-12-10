/**
 * features/controller/content/ContentEditorBoundary.tsx
 * ---------------------------------------------------------------------------
 * An error boundary around the KIND-EDITOR SLOT only (news-network story 17 review). STAFF world.
 *
 * WHY. A kind editor is channel code the shell does not own. Before this, any throw inside one (a
 * render error, an effect, a library crash) went up to the app's root boundary, which treated it
 * as a
 * failed routing decision and sent the controller to /login, costing them the page that holds
 * Retract. Now the editor slot fails alone: the message "The editor failed. Your last saved draft
 * is
 * safe." and a Retry button stand where the editor was, and the rest of the view (status, Publish /
 * Schedule / Retract / Restore, back to list) stays mounted and usable.
 *
 * SAFE BY CONSTRUCTION. Edits reach the draft only through the editor's `onChange`, so an unmounted
 * editor cannot autosave anything new; a save already scheduled sends the last good draft (what
 * "safe" means). Retry REMOUNTS the editor from the shell's current draft. The error is logged with
 * `console.error` once. The view keys this component on item id + `draftEpoch`, so loading another
 * item or replacing the draft wholesale starts it fresh.
 */

import { Component, Fragment, type ReactNode } from 'react'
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

export const EDITOR_FAILED_MESSAGE = 'The editor failed. Your last saved draft is safe.'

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

  componentDidCatch(error: unknown): void {
    console.error('The content editor failed to render.', error)
  }

  render() {
    if (this.state.failed) {
      return (
        <Box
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
    return <Fragment key={this.state.attempt}>{this.props.children}</Fragment>
  }
}
