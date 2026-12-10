/**
 * features/news/containers/OutletIndexContainer.tsx
 * ---------------------------------------------------------------------------
 * `/news`: the outlet index (news-network 02; NWS-015). Lists the exercise's enabled news
 * outlets (`useOutlets('news')`) as a real list of real links. Each card sits in ITS OWN
 * `OutletSkinScope`, so it carries that outlet's accent and logo with no token bleed to its
 * neighbours; the page chrome around the list is the exercise brand.
 *
 *   zero outlets  an in-fiction empty state (still one `h1`)
 *   one outlet    a replace-redirect to that outlet's home
 *   several       the list
 *   `news` disabled / unknown channel: `ChannelNotFound` (the same not-found as everywhere)
 *   loading / error: `NewsLoading` / `NewsError` with a retry.
 *
 * Links are host-relative, built from the outlet slug (`newsHomePath`); no exercise id appears
 * in any URL (XC-001).
 *
 * World: participant. No COBRA, no MUI; FontAwesome not needed (no icons).
 */

import { Link, Navigate } from 'react-router-dom'
import { ChannelNotFound, OutletSkinScope, useOutlets } from '@/features/channels'
import { newsHomePath } from '../masthead'
import { NewsError, NewsLoading } from './NewsStates'
import { useFocusOnSettle, useNewsPageTitle } from './newsPageContext'
import styles from './containers.module.css'

export function OutletIndexContainer() {
  const { status, outlets, refetch } = useOutlets('news')
  const showing = status === 'ready'
  useNewsPageTitle(showing ? 'News' : null)
  useFocusOnSettle(status !== 'loading')

  if (status === 'loading') return <NewsLoading />
  if (status === 'not-found') return <ChannelNotFound />
  if (status === 'error' || outlets === undefined) {
    return <NewsError onRetry={() => void refetch()} />
  }
  const [only] = outlets
  if (outlets.length === 1 && only !== undefined) {
    return <Navigate to={newsHomePath(only.slug)} replace />
  }

  return (
    <main className={styles.page} data-testid="outlet-index">
      <h1 className={styles.title}>News</h1>
      {outlets.length === 0
        ? (
          <p className={styles.text} data-testid="outlet-index-empty">
            There are no news stories to show just now. Check back soon.
          </p>
        )
        : (
          <ul className={styles.list} aria-label="News outlets">
            {outlets.map(outlet => (
              <li key={outlet.id}>
                <OutletSkinScope outlet={outlet}>
                  <Link to={newsHomePath(outlet.slug)} className={styles.card}>
                    {outlet.logo !== null && (
                      <img
                        className={styles.logo}
                        src={outlet.logo.url}
                        alt=""
                        width={outlet.logo.width ?? undefined}
                        height={outlet.logo.height ?? undefined}
                      />
                    )}
                    <span className={styles.cardText}>
                      <span className={styles.name}>{outlet.name}</span>
                      {outlet.tagline !== null && outlet.tagline.trim() !== '' && (
                        <span className={styles.tagline}>{outlet.tagline.trim()}</span>
                      )}
                    </span>
                  </Link>
                </OutletSkinScope>
              </li>
            ))}
          </ul>
        )}
    </main>
  )
}
