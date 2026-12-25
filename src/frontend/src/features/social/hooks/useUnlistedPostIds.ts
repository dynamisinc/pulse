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
 * reports no ids. Ids only (XC-002); participant world, no UI.
 *
 * STALE (exercise-portal story 19, CR-001). A mount with NO stream has no other takedown
 * path, so when it cannot re-read it can no longer say that anything it holds is still up:
 * `stale` is true after a failed check, or with no successful check for two periods (a hung
 * read), and false again at the next successful one. A consumer that must fail closed
 * blanks what it holds while `stale`. With a stream it is always false.
 *
 * Reads are coalesced by the store, so two consumers that mount together cost one GET per
 * period. A joined read may report a takedown one period late, as an unshared read would;
 * a stale page never un-blanks a post.
 */

import { useEffect, useMemo, useState } from 'react'
import { useExerciseContext } from '@/core/exerciseContext'
import { HubConnectionState, realtimeConnection } from '@/core/realtime/connection'
import { affordancesAvailable, useShellContext } from '@/features/participant-shell/mountContract'
import { exploreFeedStore } from '../explore/exploreFeedStore'

/** How often a mount re-reads while it has no live push. */
export const UNLISTED_RECHECK_MS = 30_000
/** A window-focus re-read is skipped this soon after the last check. */
export const FOCUS_GRACE_MS = 5_000

const NONE: ReadonlySet<string> = new Set()

export interface UnlistedPosts {
  /** Ids the newest page no longer lists. */
  readonly ids: ReadonlySet<string>
  /** No stream, and the server cannot currently be asked (see STALE above). */
  readonly stale: boolean
}

/** `getIds` is read at each check and must be stable. */
export function useUnlistedPostIds(getIds: () => readonly string[]): UnlistedPosts {
  const { exerciseId } = useExerciseContext()
  const { variant } = useShellContext()
  const stream = affordancesAvailable(variant)
  const [found, setFound] = useState({ scope: exerciseId, ids: NONE })
  const [stale, setStale] = useState(false)

  useEffect(() => {
    let live = true
    let gap = realtimeConnection.state !== HubConnectionState.Connected
    let timer: ReturnType<typeof setInterval> | undefined
    let recent: ReturnType<typeof setTimeout> | undefined
    let deadline: ReturnType<typeof setTimeout> | undefined
    // Checks are numbered, so a slow one that settles late cannot overrule a newer answer.
    let checks = 0
    let succeeded = 0
    let failed = 0

    /** Restarts the two-period wait for a successful check (mounts with no stream only). */
    const expect = () => {
      if (stream) return
      clearTimeout(deadline)
      deadline = setTimeout(() => setStale(true), 2 * UNLISTED_RECHECK_MS)
    }

    const check = (fresh = false) => {
      clearTimeout(recent)
      recent = setTimeout(() => {
        recent = undefined
      }, FOCUS_GRACE_MS)
      // Captured before the read, so a post that arrives meanwhile is not judged by it.
      const asked = getIds()
      // With a stream there is nothing to do; without one the read also brings new posts.
      if (stream && asked.length === 0) return
      const turn = (checks += 1)
      exploreFeedStore.refresh({ fresh })
        .then(ids => {
          if (!live) return
          succeeded = Math.max(succeeded, turn)
          // A read older than the latest failure says nothing about the server now.
          if (turn > failed) {
            expect()
            setStale(false)
          }
          const listed = new Set(ids)
          const missing = asked.filter(id => !listed.has(id))
          if (missing.length === 0) return
          setFound(previous => {
            const held = previous.scope === exerciseId ? previous.ids : NONE
            if (missing.every(id => held.has(id))) return previous
            return { scope: exerciseId, ids: new Set([...held, ...missing]) }
          })
        })
        .catch(() => {
          if (!live || stream || turn < succeeded) return
          failed = Math.max(failed, turn)
          setStale(true)
        })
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
    expect()
    window.addEventListener('focus', onFocus)
    return () => {
      live = false
      offState()
      clearInterval(timer)
      clearTimeout(recent)
      clearTimeout(deadline)
      window.removeEventListener('focus', onFocus)
    }
  }, [exerciseId, stream, getIds])

  const ids = found.scope === exerciseId ? found.ids : NONE
  return useMemo(() => ({ ids, stale: !stream && stale }), [ids, stream, stale])
}
