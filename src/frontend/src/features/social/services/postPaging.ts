/**
 * features/social/services/postPaging.ts
 * ---------------------------------------------------------------------------
 * The page cursor every post read shares (feeds-discovery/08, #345). Participant world: pure
 * functions, no UI, no network.
 *
 * Posts are ordered by scenario time, newest first, then id. A cursor is the last post already
 * held, as `(scenarioTime, id)`; the next page starts strictly after it, so posts sharing an
 * instant are neither skipped nor repeated. Scenario time only, never the wall clock (COR-053),
 * and it names a position, never an exercise (COR-001).
 *
 * The cursor always comes from the RAW page, in the server's order: a post the UI drops (an
 * unknown author, a take-down) must not move it.
 */

import type { Post } from '@/features/social'

export interface PostCursor {
  /** The scenario time (ISO) of the last post held. */
  readonly before: string
  /** That post's id. */
  readonly beforeId: string
}

/** One page to ask for: its size and, after the first page, the post it follows. */
export interface PostPageRequest extends Partial<PostCursor> {
  readonly take: number
}

/** Where the page after `page` starts, or `undefined` when `page` was short, so the last. */
export function cursorAfter(page: readonly Post[], take: number): PostCursor | undefined {
  const last = page[page.length - 1]
  return last === undefined || page.length < take
    ? undefined
    : { before: last.scenarioTime, beforeId: last.id }
}

/** Newest scenario time first; the id breaks a tie, descending. */
function newestFirst(a: Post, b: Post): number {
  const diff = Date.parse(b.scenarioTime) - Date.parse(a.scenarioTime)
  if (diff !== 0 && !Number.isNaN(diff)) return diff
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0
}

/** The mock adapters' page: the same order, cursor and size the server applies. */
export function mockPage(posts: readonly Post[], page: PostPageRequest): Post[] {
  const { before, beforeId, take } = page
  const instant = before === undefined ? Number.POSITIVE_INFINITY : Date.parse(before)
  return posts
    .filter(post => {
      const time = Date.parse(post.scenarioTime)
      return time < instant || (time === instant && beforeId !== undefined && post.id < beforeId)
    })
    .sort(newestFirst)
    .slice(0, take)
}
