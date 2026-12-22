/**
 * features/social/hooks/useUnlistedPostIds.ts
 * ---------------------------------------------------------------------------
 * Which of a channel's held posts the server NO LONGER LISTS (exercise-portal story 10;
 * CTL-025, NFR-003). `useRemovedPostIds` only knows the takedowns it was pushed, and two
 * mounts never hear some of them:
 *
 *   - a push sent while the hub connection was down is lost: re-read once it is back;
 *   - an observer / read-only mount opens no hub at all (D1-011): re-read every
 *     {@link UNLISTED_RECHECK_MS} and when the window regains focus.
 *
 * Each check re-reads the baseline (`resolveFeed`, the same session-scoped top-level
 * read) and records the asked ids that are missing from it. It fails closed: a post
 * that fell off the end of the server's newest page is reported too. A failed read
 * reports nothing. Ids only (XC-002); participant world, no UI.
 */

import { useEffect, useState } from 'react'
import { useExerciseContext } from '@/core/exerciseContext'
import { HubConnectionState, realtimeConnection } from '@/core/realtime/connection'
import { affordancesAvailable, useShellContext } from '@/features/participant-shell/mountContract'
import { resolveFeed } from '../services/feedService'

/** How often a mount with no stream re-reads. */
export const UNLISTED_RECHECK_MS = 30_000

const NONE: ReadonlySet<string> = new Set()

/** `getIds` is read at each check and must be stable. */
export function useUnlistedPostIds(getIds: () => readonly string[]): ReadonlySet<string> {
  const { exerciseId } = useExerciseContext()
  const { variant } = useShellContext()
  const stream = affordancesAvailable(variant)
  const [found, setFound] = useState({ scope: exerciseId, ids: NONE })

  useEffect(() => {
    let live = true
    const check = () => {
      // Captured before the read, so a post that arrives meanwhile is not judged by it.
      const asked = getIds()
      if (asked.length === 0) return
      resolveFeed()
        .then(posts => {
          if (!live) return
          const listed = new Set(posts.map(post => post.id))
          const missing = asked.filter(id => !listed.has(id))
          if (missing.length === 0) return
          setFound(previous => {
            const held = previous.scope === exerciseId ? previous.ids : NONE
            if (missing.every(id => held.has(id))) return previous
            return { scope: exerciseId, ids: new Set([...held, ...missing]) }
          })
        })
        .catch(() => {})
    }

    let gap = realtimeConnection.state !== HubConnectionState.Connected
    const offState = realtimeConnection.onStateChange(state => {
      if (state !== HubConnectionState.Connected) {
        gap = true
      } else if (gap) {
        gap = false
        check()
      }
    })
    if (stream) {
      return () => {
        live = false
        offState()
      }
    }
    const timer = setInterval(check, UNLISTED_RECHECK_MS)
    window.addEventListener('focus', check)
    return () => {
      live = false
      offState()
      clearInterval(timer)
      window.removeEventListener('focus', check)
    }
  }, [exerciseId, stream, getIds])

  return found.scope === exerciseId ? found.ids : NONE
}
