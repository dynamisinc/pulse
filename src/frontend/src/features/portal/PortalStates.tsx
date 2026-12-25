/**
 * features/portal/PortalStates.tsx
 * ---------------------------------------------------------------------------
 * What the portal shows before it has a page (exercise-portal story 17): a
 * quiet skeleton while loading, and a calm in-fiction "temporarily
 * unavailable" with a retry when the read failed or the body was out of shape.
 * Never blank, never a COBRA error, no platform or exercise words.
 *
 * Both render in the portal's DEFAULT skin: the exercise's overrides arrive
 * with the page they are standing in for. The skeleton has no `h1` on purpose,
 * so focus waits for the masthead's.
 *
 * World: participant. CSS Module over the skin variables; no COBRA, no MUI.
 */

import { useChannelTitle } from '@/features/channels/routing'
import { PortalSkinScope } from './skin'
import styles from './PortalChannel.module.css'

export function PortalLoading() {
  return (
    <PortalSkinScope>
      <main className={styles.page} aria-busy="true" data-testid="portal-loading">
        <p role="status" className={styles.srOnly}>Loading</p>
        <div className={styles.skeleton} aria-hidden="true">
          <div className={styles.band} />
          <div className={styles.lead} />
          <div className={styles.line} />
          <div className={styles.line} />
          <div className={styles.lineShort} />
        </div>
      </main>
    </PortalSkinScope>
  )
}

export function PortalUnavailable({ onRetry }: { readonly onRetry: () => void }) {
  useChannelTitle('Temporarily unavailable')
  return (
    <PortalSkinScope>
      <main className={styles.page} data-testid="portal-unavailable">
        <div className={styles.message}>
          <h1 className={styles.title}>Temporarily unavailable</h1>
          <p className={styles.text}>
            We can&rsquo;t bring up this page right now. Please try again in a moment.
          </p>
          <button type="button" className={styles.retry} onClick={onRetry}>
            Try again
          </button>
        </div>
      </main>
    </PortalSkinScope>
  )
}
