/**
 * features/social/services/removalCatchUp.ts
 * ---------------------------------------------------------------------------
 * Finds the posts taken down while this tab was not being told (CTL-025, #462 item 3).
 * Participant world: a service, no UI.
 *
 * WHY. A takedown is pushed once (`PostRemoved`) and never replayed, so a tab whose live connection
 * was down kept showing the post until a reload. When the connection is back this asks the server
 * which of the posts held (`heldPosts`) still exist, and records the others in `removedPosts`:
 * from there it is exactly as if the push had arrived, and every surface drops the post in place.
 * Nothing is reloaded, so the reader's place and the pages they loaded stay.
 *
 * HOW IT TELLS. `GET /api/feed?includeReplies=true` lists every post of the exercise that is not
 * taken down, newest first. One page therefore answers for a whole stretch of scenario time: a held
 * post that falls inside the stretch and is not listed is gone. The reads start at the newest held
 * post and jump over the stretches where nothing is held, so their number follows what is on
 * screen, not the length of the exercise. A post is judged missing only by a page that covers its
 * instant completely:
 *   - what is held is noted BEFORE each check, so a post that arrives during it is not judged;
 *   - All Posts with replies, whatever the surface: a post leaves Following when its author is
 *     unfollowed, and that is not a removal;
 *   - a page that ends on a held post's own millisecond has not covered it (the wire carries more
 *     digits than `Date` keeps): the next read goes on from the page's last post;
 *   - a failed or malformed read judges nothing and is tried again, as is one with no answer
 *     within `READ_DEADLINE_MS` (the client sets no timeout, and a phone that changed network can
 *     leave a request hanging).
 *
 * WHEN. After a loss, once `Connected`: after a short random wait, so a whole room does not ask
 * in the same instant, and once more `SETTLE_MS` later for posts a read brought in meanwhile
 * that may predate the removal. While only the live connection is down, about every
 * `DOWN_CHECK_MS`. Repeated failures are retried ever more slowly, so a server that is
 * struggling is not held down. In a hidden tab both wait until it is looked at. A page load
 * whose first connection comes up promptly checks nothing.
 *
 * ISOLATION (COR-001). The answer is about the session the request is signed with, so nothing is
 * asked or believed unless this page's sign-in is still the stored one (`canRead`): another tab's
 * sign-in into another exercise would make every post here look removed. `reset` (every session
 * reset) forgets everything, a read in flight included.
 */

import { HubConnectionState } from '@/core/realtime/connection'
import type { RealtimeConnection } from '@/core/realtime/connection'
import type { HeldPost } from './heldPosts'
import type { PostCursor, PostPageRequest } from './postPaging'

/** The random wait before the first check after a reconnect. */
export const CATCH_UP_SPREAD_MS = 1_500
/** The wait before the second check after a reconnect. */
export const SETTLE_MS = 10_000
/** The wait after a check that has more to ask, and after a first failure. Like every wait here it
 *  is followed by the random one. */
export const RETRY_MS = 5_000
/** The wait doubles with each failure in a row, up to this. */
export const RETRY_MAX_MS = 60_000
/** A read without an answer for this long has failed. */
export const READ_DEADLINE_MS = 15_000
/** How often held posts are checked while the live connection is down. */
export const DOWN_CHECK_MS = 30_000
/** A first connection that takes longer than this counts as a loss. */
export const FIRST_CONNECT_GRACE_MS = 3_000
/** Reads in one go; the rest follow after `RETRY_MS`. */
export const MAX_READS = 10
/** The server's largest feed page. */
const MAX_TAKE = 200
/** Posts asked for beyond the number held, for those in between that are not. */
const TAKE_SLACK = 50

export interface RemovalCatchUpOptions {
  readonly connection: Pick<RealtimeConnection, 'state' | 'lost' | 'onStateChange'>
  /** One page of every post of the exercise, replies included. Rejects on a malformed page. */
  readonly readPage: (page: PostPageRequest) => Promise<readonly HeldPost[]>
  readonly held: {
    getAll(): readonly HeldPost[]
    onRegister(listener: () => void): () => void
  }
  readonly removed: {
    has(postId: string): boolean
    addAll(postIds: readonly string[]): void
  }
  /** This page's own sign-in is the one a request would be sent with. */
  readonly canRead: () => boolean
  /** The first check after a reconnect is complete. */
  readonly onCaughtUp?: () => void
}

export interface RemovalCatchUp {
  /** Forgets the outage and any check in flight (the session is ending). */
  reset(): void
}

interface Timed extends HeldPost {
  readonly ms: number
}

const isTabHidden = () =>
  typeof document !== 'undefined' && document.visibilityState === 'hidden'

/** Rejects at the deadline; an answer after that is ignored. */
function withDeadline<T>(read: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const expiry = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error('removalCatchUp: no answer in time')), READ_DEADLINE_MS)
  })
  return Promise.race([read, expiry]).finally(() => clearTimeout(timer))
}

export function createRemovalCatchUp(options: RemovalCatchUpOptions): RemovalCatchUp {
  const { connection, readPage, held, removed, canRead, onCaughtUp } = options

  /** A removal may have been missed since the last complete check. */
  let missed = false
  /** The first check after the reconnect is done; the second is waiting. */
  let settling = false
  /** Ids already looked up since the connection last changed. */
  const judged = new Set<string>()
  /** Bumped whenever a check in flight stops being wanted. */
  let run = 0
  /** Checks failed in a row since the connection last changed. */
  let failures = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let grace: ReturnType<typeof setTimeout> | undefined
  /** A check is due, and waits for the tab to be looked at. */
  let parked = false

  function cancel(): void {
    run += 1
    failures = 0
    clearTimeout(timer)
    clearTimeout(grace)
    grace = undefined
    parked = false
  }

  function schedule(delayMs: number): void {
    clearTimeout(timer)
    timer = setTimeout(() => void check(), delayMs + Math.random() * CATCH_UP_SPREAD_MS)
  }

  function beginLoss(): void {
    cancel()
    missed = true
    settling = false
    judged.clear()
    schedule(DOWN_CHECK_MS)
  }

  function reset(): void {
    cancel()
    missed = false
    settling = false
    judged.clear()
  }

  /** Looks up what is held. False when it stopped at `MAX_READS`. Rejects when a read fails. */
  async function lookUp(mine: number): Promise<boolean> {
    let rest = held.getAll()
      .filter(post => !judged.has(post.id) && !removed.has(post.id))
      .map((post): Timed => ({ ...post, ms: Date.parse(post.scenarioTime) }))
      .filter(post => !Number.isNaN(post.ms))
      .sort((a, b) => b.ms - a.ms)
    let after: PostCursor | undefined

    for (let reads = 0; ; reads += 1) {
      const newest = rest[0]
      if (newest === undefined) return true
      if (reads === MAX_READS) return false

      const take = Math.min(MAX_TAKE, rest.length + TAKE_SLACK)
      const page = await withDeadline(readPage({
        take,
        // One millisecond past it: `before` is exclusive, and `ms` has dropped the finer digits.
        ...(after ?? { before: new Date(newest.ms + 1).toISOString() }),
      }))
      if (mine !== run) return true
      if (!canRead()) {
        reset()
        return true
      }

      const listed = new Set(page.map(post => post.id))
      const last = page[page.length - 1]
      const end = last === undefined || page.length < take
        ? Number.NEGATIVE_INFINITY
        : Date.parse(last.scenarioTime)
      if (Number.isNaN(end)) throw new Error('removalCatchUp: a page ends on an unreadable time')
      const left: Timed[] = []
      const missing: string[] = []
      for (const post of rest) {
        if (!listed.has(post.id)) {
          if (post.ms <= end) {
            left.push(post)
            continue
          }
          missing.push(post.id)
        }
        judged.add(post.id)
      }
      if (missing.length > 0) removed.addAll(missing)

      rest = left
      after = last !== undefined && left[0]?.ms === end
        ? { before: last.scenarioTime, beforeId: last.id }
        : undefined
    }
  }

  async function check(): Promise<void> {
    run += 1
    const mine = run
    if (!canRead()) {
      reset()
      return
    }
    const live = connection.state === HubConnectionState.Connected
    if ((!live || failures > 0) && isTabHidden()) {
      parked = true
      return
    }

    let complete: boolean
    try {
      complete = await lookUp(mine)
    } catch {
      if (mine !== run) return
      const wait = Math.min(RETRY_MS * 2 ** failures, RETRY_MAX_MS)
      failures += 1
      schedule(live ? wait : Math.max(wait, DOWN_CHECK_MS))
      return
    }
    if (mine !== run) return
    failures = 0
    if (!complete) {
      schedule(RETRY_MS)
    } else if (!live) {
      judged.clear()
      schedule(DOWN_CHECK_MS)
    } else if (!settling) {
      settling = true
      onCaughtUp?.()
      schedule(SETTLE_MS)
    } else {
      reset()
    }
  }

  connection.onStateChange((state, reason) => {
    if (state === HubConnectionState.Connected) {
      cancel()
      if (!missed) return
      settling = false
      judged.clear()
      schedule(0)
    } else if (reason === 'stopped' && !canRead()) {
      reset()
    } else {
      beginLoss()
    }
  })

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (!parked || isTabHidden()) return
      parked = false
      schedule(0)
    })
  }

  // Posts are held, so a connection is wanted. The state listener cannot say that one was lost
  // before this session began, nor that the first one is failing: neither is announced.
  held.onRegister(() => {
    if (missed || grace !== undefined || connection.state === HubConnectionState.Connected) return
    if (connection.lost === true) beginLoss()
    else grace = setTimeout(beginLoss, FIRST_CONNECT_GRACE_MS)
  })

  return { reset }
}
