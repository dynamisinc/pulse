/**
 * features/social/hooks/useHeldPosts.ts
 * ---------------------------------------------------------------------------
 * Registers the posts a component or hook holds with `heldPosts` while it is mounted, so one taken
 * down during an outage leaves it when the connection is back. Participant world: no UI.
 */

import { useEffect, useLayoutEffect, useRef } from 'react'
import { heldPosts, type HeldPostSource } from '../services/heldPosts'

/** @param posts Read at each check, never during a render. An inline function is fine. */
export function useHeldPosts(posts: HeldPostSource): void {
  const latest = useRef(posts)
  useLayoutEffect(() => { latest.current = posts })
  useEffect(() => heldPosts.register(() => latest.current()), [])
}
