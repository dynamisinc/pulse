/**
 * features/news/article/SlotBoundary.tsx
 * ---------------------------------------------------------------------------
 * A tiny error boundary around each INJECTED slot (news-network 04, review L3): if one slot
 * (hero, breaking, correction, share, rail, footer, tombstone) throws while rendering, it
 * renders nothing and the rest of the article stays up. It says nothing to the reader: no
 * platform error chrome inside the fiction. The error is logged for developers.
 *
 * SLOT CONTRACT (also in README.md): a slot renders presentational content only: no `h1`
 * (the head block owns the page's one), no `main` or other page landmark, and no portals.
 *
 * World: participant. No UI of its own.
 */

import { Component, type ErrorInfo, type ReactNode } from 'react'

interface SlotBoundaryProps {
  readonly slot: string
  readonly children: ReactNode
}

interface SlotBoundaryState {
  readonly failed: boolean
}

export class SlotBoundary extends Component<SlotBoundaryProps, SlotBoundaryState> {
  state: SlotBoundaryState = { failed: false }

  static getDerivedStateFromError(): SlotBoundaryState {
    return { failed: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`ArticlePage: the "${this.props.slot}" slot failed to render`, error, info)
  }

  render(): ReactNode {
    return this.state.failed ? null : this.props.children
  }
}
