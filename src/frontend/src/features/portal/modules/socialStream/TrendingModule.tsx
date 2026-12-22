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
 * re-order per 4 s, never while the pointer or focus is on them.
 *
 * Participant world: CSS Module, no COBRA, no MUI.
 */

import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { useExerciseContext } from '@/core/exerciseContext'
import {
  SocialBrandScope,
  socialPaths,
  useTrending,
  type TrendingTopic,
} from '@/features/social'
import { ModuleFrame, ModuleLink, type PortalModuleProps } from '@/features/portal/layout'
import { createCoalescer, type Coalescer } from './coalescer'
import { useHoldHandlers } from './useHoldHandlers'
import { excerptStatus } from './useSocialExcerpt'
import styles from './SocialStream.module.css'

export const TRENDING_TITLE = 'Trending'
const TRENDING_SIZE = 5

function TrendingFeed({ store }: { readonly store: Coalescer<TrendingTopic> }) {
  const { topics, loading, failed } = useTrending(TRENDING_SIZE)
  useEffect(() => {
    store.push({ items: topics, settled: !loading, failed })
  }, [store, topics, loading, failed])
  return null
}

function TrendingView(props: PortalModuleProps & { readonly store: Coalescer<TrendingTopic> }) {
  const { moduleId, store } = props
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const hold = useHoldHandlers(store, snapshot.slots)

  return (
    <ModuleFrame moduleId={moduleId} title={TRENDING_TITLE} status={excerptStatus(snapshot)}>
      <SocialBrandScope>
        <div {...hold} className={styles.panel} aria-live="off">
          <ol className={styles.chips} role="list">
            {snapshot.slots.map(topic => topic && (
              <li key={topic.tag} className={styles.chipItem}>
                <ModuleLink
                  moduleId={moduleId}
                  to={socialPaths.hashtag(topic.tag)}
                  className={styles.chip}
                >
                  {topic.display}
                </ModuleLink>
              </li>
            ))}
          </ol>
        </div>
      </SocialBrandScope>
    </ModuleFrame>
  )
}

export function TrendingModule(props: PortalModuleProps) {
  const { exerciseId } = useExerciseContext()
  const store = useMemo(() => {
    void exerciseId // the store's lifetime is the exercise's
    return createCoalescer<TrendingTopic>({ size: TRENDING_SIZE, key: topic => topic.tag })
  }, [exerciseId])
  useEffect(() => () => store.dispose(), [store])
  return (
    <>
      <TrendingFeed store={store} />
      <TrendingView {...props} store={store} />
    </>
  )
}
