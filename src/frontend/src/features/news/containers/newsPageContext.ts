/**
 * features/news/containers/newsPageContext.ts
 * ---------------------------------------------------------------------------
 * What `NewsChannel` shares with the route containers beneath it (news-network 02; NFR-001):
 *
 *  - the focus scope (`scopeRef`), so a container can follow focus to the page heading once its
 *    data has settled (`useFocusOnSettle`);
 *  - the polite announcer (`announce`), so a container can say the page title once it knows it
 *    (`useNewsPageTitle`: it sets `document.title` through the foundation `useChannelTitle` AND
 *    announces it; foundation 12 already moves focus on a path change, this covers a title that
 *    only exists after the read lands).
 *
 * World: participant. No UI.
 */

import { createContext, useContext, useLayoutEffect, useRef, useEffect, type RefObject } from 'react'
import { useChannelTitle } from '@/features/channels/routing'

export interface NewsPageContextValue {
  readonly scopeRef: RefObject<HTMLElement | null>
  readonly announce: (title: string) => void
}

export const NewsPageContext = createContext<NewsPageContextValue | null>(null)

/** The first visible `h1` under `root` (a hidden subtree is skipped). */
function visibleHeading(root: HTMLElement): HTMLElement | null {
  for (const heading of root.querySelectorAll<HTMLElement>('h1')) {
    if (heading.closest('[hidden]') === null) return heading
  }
  return null
}

/**
 * Sets the document title while mounted and announces it politely when it becomes known.
 * Pass `null` while the title is not known yet (a loading state): the title stays a neutral
 * "Loading" and nothing is announced. In-fiction words only.
 */
export function useNewsPageTitle(title: string | null): void {
  useChannelTitle(title ?? 'Loading')
  const context = useContext(NewsPageContext)
  const announce = context?.announce
  useEffect(() => {
    if (title !== null) announce?.(title)
  }, [title, announce])
}

/**
 * When a page goes from "waiting for its data" to settled, and focus was stranded by the swap
 * (the loading heading it sat on has gone, so it is on `body` or the scope), move focus to the
 * page's new `h1`. Foundation 12's `useChannelSwitchFocus` places focus at the path change; the
 * heading it found may have been the loading one. Focus the reader has moved elsewhere is never
 * taken. The first render is left alone.
 */
export function useFocusOnSettle(settled: boolean): void {
  const scopeRef = useContext(NewsPageContext)?.scopeRef
  const wasSettled = useRef(settled)
  useLayoutEffect(() => {
    const before = wasSettled.current
    wasSettled.current = settled
    if (!settled || before) return
    const scope = scopeRef?.current
    if (scope === null || scope === undefined) return
    const active = document.activeElement
    const stranded = active === null || active === document.body || active === scope
    if (!stranded) return
    const heading = visibleHeading(scope)
    if (heading === null) return
    if (!heading.hasAttribute('tabindex')) heading.setAttribute('tabindex', '-1')
    heading.focus({ preventScroll: true })
  }, [settled, scopeRef])
}
