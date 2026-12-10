/**
 * features/news/containers/NewsRouteBoundary.tsx
 * ---------------------------------------------------------------------------
 * The last line of defence around the news routes (news-network 02). `ArticlePage`'s slot
 * boundaries cannot contain a throw from an effect CLEANUP that runs while an item is swapped
 * (A -> B): that error goes to the nearest boundary ABOVE the page. This is that boundary: a
 * participant sees the exercise-brand error state with a retry, never a white screen, and a
 * navigation (the `resetKey`) or the retry clears it.
 *
 * World: participant. The fallback is `NewsError` (brand variables, in-fiction words).
 */

import { Component, type ErrorInfo, type ReactNode } from 'react'
import { NewsError } from './NewsStates'

interface NewsRouteBoundaryProps {
  /** A change (the pathname) clears a caught error. */
  readonly resetKey: string
  readonly children: ReactNode
}

interface NewsRouteBoundaryState {
  readonly failed: boolean
  readonly resetKey: string
}

export class NewsRouteBoundary extends Component<NewsRouteBoundaryProps, NewsRouteBoundaryState> {
  state: NewsRouteBoundaryState = { failed: false, resetKey: this.props.resetKey }

  static getDerivedStateFromProps(
    props: NewsRouteBoundaryProps,
    state: NewsRouteBoundaryState,
  ): NewsRouteBoundaryState | null {
    return props.resetKey === state.resetKey ? null : { failed: false, resetKey: props.resetKey }
  }

  static getDerivedStateFromError(): Partial<NewsRouteBoundaryState> {
    return { failed: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // Development only: nothing internal is logged for a participant with devtools open.
    if (import.meta.env.DEV) console.error('News route failed', error, info)
  }

  render(): ReactNode {
    return this.state.failed
      ? <NewsError onRetry={() => this.setState({ failed: false })} />
      : this.props.children
  }
}
