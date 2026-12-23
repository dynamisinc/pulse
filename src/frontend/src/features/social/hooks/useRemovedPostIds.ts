/**
 * features/social/hooks/useRemovedPostIds.ts
 * ---------------------------------------------------------------------------
 * The participant-side REACTIVE read of "which posts are taken down" (exercise-portal
 * story 10; CTL-025), for channels that hold their own slice of Social's posts and must
 * drop one at once (the portal's Pulse rail and kiosk slide, which freeze on pause).
 * The same read as the console's `features/controller/hooks/useRemovedPostIds.ts`, over
 * the same session store (`services/removedPosts`, written by every `PostRemoved` push).
 * Read-only: ids and nothing else (XC-002). Participant world; a hook, no UI.
 */

import { useSyncExternalStore } from 'react'
import { removedPosts } from '../services/removedPosts'

/** The ids taken down in this session. Identity changes only when the set does. */
export function useRemovedPostIds(): ReadonlySet<string> {
  return useSyncExternalStore(removedPosts.subscribe, removedPosts.getAll, removedPosts.getAll)
}
