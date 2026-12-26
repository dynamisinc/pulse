/**
 * features/staffShell/previewRouter.tsx
 * ---------------------------------------------------------------------------
 * PREVIEW-ONLY in-memory routing for "Preview as participant" (exercise-portal
 * story 24, COR-041). It lets a REAL participant channel, which uses plain
 * React Router `Link` / `useNavigate` / `useLocation` / `useParams` / `Routes`,
 * run inside a staff route without ever touching `window.location` or
 * `window.history`.
 *
 * WHY IT RESETS REACT ROUTER'S CONTEXTS. The app runs on `createBrowserRouter`,
 * and `<Router>` throws when it finds a router above it. `<MemoryRouter>` has
 * the same guard. So this module clears the five contexts a router publishes
 * (location, navigation, route, data router and data router state) and then
 * mounts the documented `<Router>` with its own location and its own navigator.
 * Below it the channel sees an ordinary, non-data router at the top level.
 *
 * THE `UNSAFE_` CONTEXTS. They are React Router internals with no stability
 * promise (tested on 7.18). This file is the ONLY place in the preview that
 * touches them, and `previewRouter.test.tsx` mounts it under a real
 * `createBrowserRouter`, so an upgrade that changes them fails a test rather
 * than the demo. `SocialRoutes.tsx` already resets `UNSAFE_RouteContext`.
 *
 * WHAT LEAVES THE PREVIEW: nothing. Every anchor activation inside is stopped
 * from reaching the browser. A React Router `Link` handles its own plain click
 * through this navigator; every other activation (a plain `<a href>` in a
 * resource body, a modifier click, a middle click) is caught here and turned
 * into the same in-memory navigation, or refused. `accepts` decides which paths
 * open; anything else is reported to `onRefused` and the preview stays put.
 *
 * World: participant half of the preview. No COBRA, no MUI, no staff tokens.
 */

import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  type ContextType,
  type MouseEvent,
  type ReactNode,
} from 'react'
import {
  createPath,
  parsePath,
  Router,
  UNSAFE_DataRouterContext,
  UNSAFE_DataRouterStateContext,
  UNSAFE_LocationContext,
  UNSAFE_NavigationContext,
  UNSAFE_RouteContext,
  type Location,
  type Navigator,
  type To,
} from 'react-router-dom'

/** An origin no real link points at, used only to resolve relative hrefs. */
const PREVIEW_ORIGIN = 'http://preview.invalid'

const NO_LOCATION = null as unknown as ContextType<typeof UNSAFE_LocationContext>
const NO_NAVIGATION = null as unknown as ContextType<typeof UNSAFE_NavigationContext>
const ROOT_ROUTE: ContextType<typeof UNSAFE_RouteContext> = {
  outlet: null,
  matches: [],
  isDataRoute: false,
}

interface History {
  readonly entries: readonly Location[]
  readonly index: number
  readonly nextKey: number
}

type Action =
  | { readonly type: 'push' | 'replace'; readonly to: To; readonly state: unknown }
  | { readonly type: 'go'; readonly delta: number }

function toLocation(to: To, state: unknown, key: string): Location {
  const parsed = typeof to === 'string' ? parsePath(to) : to
  const pathname = parsed.pathname ?? '/'
  return {
    pathname: pathname.startsWith('/') ? pathname : `/${pathname}`,
    search: parsed.search ?? '',
    hash: parsed.hash ?? '',
    state: state ?? null,
    key,
  }
}

function reducer(history: History, action: Action): History {
  if (action.type === 'go') {
    const index = Math.min(Math.max(history.index + action.delta, 0), history.entries.length - 1)
    return index === history.index ? history : { ...history, index }
  }
  const next = toLocation(action.to, action.state, `preview-${history.nextKey}`)
  const current = history.entries[history.index]
  const replace = action.type === 'replace'
    || (current !== undefined && createPath(current) === createPath(next))
  const entries = replace
    ? history.entries.map((entry, i) => (i === history.index ? next : entry))
    : [...history.entries.slice(0, history.index + 1), next]
  return {
    entries,
    index: replace ? history.index : history.index + 1,
    nextKey: history.nextKey + 1,
  }
}

export interface PreviewHistory {
  readonly canGoBack: boolean
  readonly back: () => void
}

export interface PreviewRouterProps {
  /** Where the preview starts, e.g. `/portal`. Read once. */
  readonly initialPath: string
  /** Whether a path opens inside the preview. */
  readonly accepts: (pathname: string) => boolean
  /** A navigation the preview does not follow: an in-app path, or `null` for off-site. */
  readonly onRefused: (pathname: string | null) => void
  /** Told on mount and on every change of page. */
  readonly onNavigated?: (pathname: string, history: PreviewHistory) => void
  readonly children: ReactNode
}

export function PreviewRouter({
  initialPath,
  accepts,
  onRefused,
  onNavigated,
  children,
}: PreviewRouterProps) {
  const [history, dispatch] = useReducer(reducer, initialPath, path => ({
    entries: [toLocation(path, null, 'default')],
    index: 0,
    nextKey: 1,
  }))
  const location = history.entries[history.index] ?? toLocation(initialPath, null, 'default')

  // Latest callbacks behind refs, so the navigator (and with it `useNavigate`) stays stable.
  const acceptsRef = useRef(accepts)
  const refusedRef = useRef(onRefused)
  const navigatedRef = useRef(onNavigated)
  useLayoutEffect(() => {
    acceptsRef.current = accepts
    refusedRef.current = onRefused
    navigatedRef.current = onNavigated
  })

  const move = useCallback((type: 'push' | 'replace', to: To, state?: unknown) => {
    const { pathname } = toLocation(to, null, '')
    if (acceptsRef.current(pathname)) dispatch({ type, to, state })
    else refusedRef.current(pathname)
  }, [])

  const navigator = useMemo<Navigator>(() => ({
    createHref: to => (typeof to === 'string' ? to : createPath(to)),
    go: delta => dispatch({ type: 'go', delta }),
    push: (to, state) => move('push', to, state),
    replace: (to, state) => move('replace', to, state),
  }), [move])

  const canGoBack = history.index > 0
  useLayoutEffect(() => {
    navigatedRef.current?.(location.pathname, {
      canGoBack,
      back: () => dispatch({ type: 'go', delta: -1 }),
    })
  }, [location.key, location.pathname, canGoBack])

  /** One anchor activation that must not reach the browser. */
  const activate = (event: MouseEvent<HTMLElement>, anchor: Element) => {
    event.preventDefault()
    const href = anchor.getAttribute('href')
    if (href === null || href === '') return
    if (href.startsWith('#')) {
      // A skip link: move inside the preview, never the staff page's address.
      const target = event.currentTarget.querySelector<HTMLElement>(`[id="${href.slice(1)}"]`)
      target?.focus()
      return
    }
    let url: URL
    try {
      url = new URL(href, `${PREVIEW_ORIGIN}${location.pathname}`)
    } catch {
      refusedRef.current(null)
      return
    }
    if (url.origin !== PREVIEW_ORIGIN) refusedRef.current(null)
    else move('push', `${url.pathname}${url.search}${url.hash}`)
  }

  const anchorOf = (event: MouseEvent<HTMLElement>): Element | null =>
    event.target instanceof Element ? event.target.closest('a[href], area[href]') : null

  // Modified and middle clicks are taken in the CAPTURE phase: no child can stop them first,
  // and a `Link` that sees `defaultPrevented` leaves them alone.
  const onClickCapture = (event: MouseEvent<HTMLDivElement>) => {
    if (!(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) return
    const anchor = anchorOf(event)
    if (anchor !== null) activate(event, anchor)
  }
  const onAuxClickCapture = (event: MouseEvent<HTMLDivElement>) => {
    const anchor = anchorOf(event)
    if (anchor !== null && event.button === 1) activate(event, anchor)
  }
  // A plain click (and Enter) bubbles: whatever a `Link` or the channel already handled is left.
  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    const anchor = anchorOf(event)
    if (anchor !== null && !event.defaultPrevented) activate(event, anchor)
  }

  return (
    <div
      data-preview-router=""
      style={{ display: 'contents' }}
      onClickCapture={onClickCapture}
      onAuxClickCapture={onAuxClickCapture}
      onClick={onClick}
    >
      <UNSAFE_DataRouterContext.Provider value={null}>
        <UNSAFE_DataRouterStateContext.Provider value={null}>
          <UNSAFE_NavigationContext.Provider value={NO_NAVIGATION}>
            <UNSAFE_LocationContext.Provider value={NO_LOCATION}>
              <UNSAFE_RouteContext.Provider value={ROOT_ROUTE}>
                <Router location={location} navigator={navigator}>
                  {children}
                </Router>
              </UNSAFE_RouteContext.Provider>
            </UNSAFE_LocationContext.Provider>
          </UNSAFE_NavigationContext.Provider>
        </UNSAFE_DataRouterStateContext.Provider>
      </UNSAFE_DataRouterContext.Provider>
    </div>
  )
}
