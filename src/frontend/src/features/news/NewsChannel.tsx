/**
 * features/news/NewsChannel.tsx
 * ---------------------------------------------------------------------------
 * The News channel's root element (news-network 02; NWS-003, NWS-011, NWS-015; D3-P1, D7-001):
 * what the shell's channel router mounts at `/news` once `index.ts` has registered it.
 *
 * WORLD AND SKINS. Participant. There is NO channel-wide skin: every outlet is its own brand,
 * so `NewsThemeScope` (the registered `themeScope`) is a pass-through and each route container
 * mounts `OutletSkinScope` around ONLY its own outlet's page. The enablement guard, the shell
 * chrome, the alert bar and every not-found sit outside any outlet scope and keep the exercise
 * brand. Nothing here imports `@/theme/*` (COBRA); a static test scans the whole feature.
 *
 * WHAT THIS ELEMENT OWNS
 *  - the route table (`routes.tsx`), matched against the router's location;
 *  - focus: a path change moves focus to the page's `h1` through foundation 12's
 *    `useChannelSwitchFocus` (the key is the pathname), and `useFocusOnSettle` follows it to the
 *    real `h1` once a page's data lands;
 *  - one polite live region that announces the page title (set by each container through
 *    `useNewsPageTitle`, which also sets `document.title`);
 *  - `NewsRouteBoundary`: a render or cleanup throw shows a retry, never a white screen.
 *
 * `options` is a test seam only (an injected realtime connection and a telemetry hook); the
 * registered element passes none.
 */

import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react'
import { useLocation } from 'react-router-dom'
import { useChannelSwitchFocus } from '@/features/participant-shell/channelRouter/useChannelSwitchFocus'
import './skins'
import { NewsRouteBoundary } from './containers/NewsRouteBoundary'
import { NewsPageContext } from './containers/newsPageContext'
import { NewsRouteView, type NewsRouteViewProps } from './routes'
import styles from './containers/containers.module.css'

export interface NewsChannelProps {
  readonly options?: Pick<NewsRouteViewProps, 'stream' | 'useViewTelemetry'>
}

/** No channel-wide skin: each outlet route mounts its own `OutletSkinScope`. */
export function NewsThemeScope({ children }: { readonly children: ReactNode }) {
  return <>{children}</>
}

export function NewsChannel({ options }: NewsChannelProps) {
  const { pathname } = useLocation()
  const scopeRef = useRef<HTMLDivElement>(null)
  const [announcement, setAnnouncement] = useState({ path: pathname, text: '' })

  useChannelSwitchFocus(scopeRef, pathname)

  const announce = useCallback((title: string) => {
    // A repeat of identical text is skipped by screen readers: alternate a trailing no-break space.
    setAnnouncement(previous => ({
      path: pathname,
      text: previous.path === pathname && previous.text === title ? `${title}\u00a0` : title,
    }))
  }, [pathname])
  const context = useMemo(() => ({ scopeRef, announce }), [announce])

  return (
    <NewsPageContext.Provider value={context}>
      <div ref={scopeRef} tabIndex={-1} data-news-channel style={{ outline: 'none' }}>
        <div role="status" aria-live="polite" aria-atomic="true" className={styles.srOnly}>
          {announcement.path === pathname ? announcement.text : ''}
        </div>
        <NewsRouteBoundary resetKey={pathname}>
          <NewsRouteView
            pathname={pathname}
            stream={options?.stream}
            useViewTelemetry={options?.useViewTelemetry}
          />
        </NewsRouteBoundary>
      </div>
    </NewsPageContext.Provider>
  )
}
