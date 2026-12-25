/**
 * features/portal/modules/socialStream/TrendingModule.tsx
 * ---------------------------------------------------------------------------
 * The portal's Trending module (exercise-portal story 10, #774; PRT-003): Social's
 * top five trends (`useTrending`; the ranking is Social's, SOC-041) as text chips,
 * each opening that hashtag's results in Pulse.
 *
 * Its own module id on the `social` channel, so a disabled Social drops it (conflict
 * C-3), and it hides when there are no topics. A burst re-ranks several times a
 * second, so the chips go through the same coalescer as the stream: at most one
 * re-order per 4 s, never while the pointer or focus is on them, and not at all while
 * paused (its own Pause/Resume, shared with the stream: WCAG 2.2.2).
 *
 * TAKEDOWN. The data wiring is `useTrendingExcerpt.ts`: a taken-down tag is blanked at
 * once. Chips stack one per row, so blanking one moves nothing.
 *
 * Participant world: CSS Module, no COBRA, no MUI.
 */

import { useSyncExternalStore } from 'react'
import { SocialBrandScope, socialPaths, type TrendingTopic } from '@/features/social'
import { ModuleFrame, ModuleLink, type PortalModuleProps } from '@/features/portal/layout'
import type { Coalescer } from './coalescer'
import { PauseButton } from './PauseButton'
import { useSharedPause } from './pauseStore'
import { useHoldHandlers } from './useHoldHandlers'
import { excerptStatus } from './useSocialExcerpt'
import { useTrendingFeed, useTrendingStore } from './useTrendingExcerpt'
import styles from './SocialStream.module.css'

export const TRENDING_TITLE = 'Trending'
const TRENDING_SIZE = 5

function TrendingFeed({ store }: { readonly store: Coalescer<TrendingTopic> }) {
  useTrendingFeed(store, TRENDING_SIZE)
  return null
}

function TrendingView(props: PortalModuleProps & { readonly store: Coalescer<TrendingTopic> }) {
  const { moduleId, store } = props
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const hold = useHoldHandlers(store, snapshot.slots)
  const setPaused = useSharedPause(store)

  return (
    <ModuleFrame moduleId={moduleId} title={TRENDING_TITLE} status={excerptStatus(snapshot)}>
      <SocialBrandScope>
        <div className={styles.panel}>
          <div className={styles.toolbar}>
            <PauseButton paused={snapshot.paused} onToggle={setPaused} />
          </div>
          <div
            {...hold}
            className={styles.region}
            role="group"
            aria-label="Trending topics"
            tabIndex={-1}
            aria-live="off"
          >
            <ol className={styles.chips} role="list">
              {snapshot.slots.map((topic, index) => (
                <li
                  key={topic ? topic.tag : `empty-${index}`}
                  className={styles.chipItem}
                  aria-hidden={topic ? undefined : true}
                >
                  {topic && (
                    <ModuleLink
                      moduleId={moduleId}
                      to={socialPaths.hashtag(topic.tag)}
                      className={styles.chip}
                    >
                      {topic.display}
                    </ModuleLink>
                  )}
                </li>
              ))}
            </ol>
          </div>
        </div>
      </SocialBrandScope>
    </ModuleFrame>
  )
}

export function TrendingModule(props: PortalModuleProps) {
  const store = useTrendingStore(TRENDING_SIZE)
  return (
    <>
      <TrendingFeed store={store} />
      <TrendingView {...props} store={store} />
    </>
  )
}
