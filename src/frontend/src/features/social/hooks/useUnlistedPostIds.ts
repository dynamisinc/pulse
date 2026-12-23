/**
 * features/social/hooks/useUnlistedPostIds.ts
 * ---------------------------------------------------------------------------
 * Which of a channel's held posts the server NO LONGER LISTS (exercise-portal story 10;
 * CTL-025, NFR-003). `useRemovedPostIds` only knows the takedowns it was pushed, and two
 * kinds of mount miss some:
 *
 *   - a hub connection that is down sends nothing: re-read every
 *     {@link UNLISTED_RECHECK_MS} while it is down, and once when it is back;
 *   - a mount with no stream (`readOnly` passive participants, `kiosk`, `preview`;
 *     D1-011) opens no hub at all: re-read on the same period and when the window
 *     regains focus (not within {@link FOCUS_GRACE_MS} of the last check).
 *
 * Each check is `exploreFeedStore.refresh()` (the same session-scoped top-level read).
 * For a mount with no stream that page also REPLACES the shared baseline, so new posts
 * arrive with it. The hook records the asked ids missing from the page. It fails closed:
 * a post that fell off the end of the server's newest page is reported too. A failed read
 * reports nothing. Ids only (XC-002); participant world, no UI.
 *
 * Reads are coalesced by the store, so two consumers that mount together cost one GET per
 * period. A joined read may report a takedown one period late, as an unshared read would;
 * a stale page never un-blanks a post.
 */

import { useEffect, useState } from 'react'
import { useExerciseContext } from '@/core/exerciseContext'
import { HubConnectionState, realtimeConnection } from '@/core/realtime/connection'
import { affordancesAvailable, useShellContext } from '@/features/participant-shell/mountContract'
import { exploreFeedStore } from '../explore/exploreFeedStore'

/** How often a mount re-reads while it has no live push. */
export const UNLISTED_RECHECK_MS = 30_000
/** A window-focus re-read is skipped this soon after the last check. */
export const FOCUS_GRACE_MS = 5_000

const NONE: ReadonlySet<string> = new Set()

/** `getIds` is read at each check and must be stable. */
export function useUnlistedPostIds(getIds: () => readonly string[]): ReadonlySet<string> {
  const { exerciseId } = useExerciseContext()
  const { variant } = useShellContext()
  const stream = affordancesAvailable(variant)
  const [found, setFound] = useState({ scope: exerciseId, ids: NONE })

  useEffect(() => {
    let live = true
    let gap = realtimeConnection.state !== HubConnectionState.Connected
    let timer: ReturnType<typeof setInterval> | undefined
    let recent: ReturnType<typeof setTimeout> | undefined

    const check = (fresh = false) => {
      clearTimeout(recent)
      recent = setTimeout(() => {
        recent = undefined
      }, FOCUS_GRACE_MS)
      // Captured before the read, so a post that arrives meanwhile is not judged by it.
      const asked = getIds()
      // With a stream there is nothing to do; without one the read also brings new posts.
      if (stream && asked.length === 0) return
      exploreFeedStore.refresh({ fresh })
        .then(ids => {
          if (!live) return
          const listed = new Set(ids)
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

    /** The period runs only while nothing is being pushed. */
    const schedule = () => {
      const wanted = !stream || gap
      if (wanted && timer === undefined) {
        timer = setInterval(() => check(), UNLISTED_RECHECK_MS)
      } else if (!wanted && timer !== undefined) {
        clearInterval(timer)
        timer = undefined
      }
    }

    const onFocus = () => {
      if ((!stream || gap) && recent === undefined) check()
    }

    const offState = realtimeConnection.onStateChange(state => {
      if (state !== HubConnectionState.Connected) {
        gap = true
        schedule()
      } else if (gap) {
        gap = false
        schedule()
        // A page read while the hub was down may predate the removals it never sent.
        check(true)
      }
    })
    schedule()
    window.addEventListener('focus', onFocus)
    return () => {
      live = false
      offState()
      clearInterval(timer)
      clearTimeout(recent)
      window.removeEventListener('focus', onFocus)
    }
  }, [exerciseId, stream, getIds])

  return found.scope === exerciseId ? found.ids : NONE
}
