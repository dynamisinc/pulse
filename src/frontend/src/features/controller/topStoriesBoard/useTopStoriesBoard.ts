/**
 * features/controller/topStoriesBoard/useTopStoriesBoard.ts
 * ---------------------------------------------------------------------------
 * The board's data and commands (exercise-portal story 22, #785). STAFF world, no UI.
 *
 * DATA. The authoring seam's published News list with its raw length (polled, so another
 * controller's pin or reorder shows within a poll: a featured change broadcasts no frame) plus the
 * staff outlet list. The channel stream adds the live part: a retraction takes the row off the
 * board at once, and publish, revise or reconnect frames re-read, throttled.
 *
 * COMMANDS. Pin and unpin are F07 `feature`; Move up / down is F07 `feature/reorder`. Nothing is
 * applied optimistically, one command runs at a time, and every command ends with a re-read.
 *
 * STALE VIEW. The server's reorder refuses (409) a list with a retracted item or a concurrent
 * save, but it has no version of the ORDER: a list built from an old view would overwrite another
 * controller's finished change. So a reorder first re-reads, and applies nothing if the pinned
 * order is no longer the one on screen. This narrows that window to one round trip; it does not
 * close it. A pin re-reads too, but only for the item's status and the next rank: it does NOT
 * compare the order, so it goes ahead if others have pinned or moved stories meanwhile.
 *
 * PARTIAL LIST. When the read was full (the server's page limit) a pin or reorder is refused, and
 * when rows were dropped as unreadable, or a featured row is one the board does not show, a reorder
 * is refused: the server unfeatures anything a reorder does not list.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useExerciseContext } from '@/core/exerciseContext'
import type { ChannelContentStaffDto } from '@/features/channels/contract'
import {
  createRefetchScheduler,
  useChannelStream,
  type RefetchScheduler,
  type UseChannelStreamOptions,
} from '@/features/channels/data'
import {
  CONTENT_LIST_LIMIT,
  getContentService,
  readContentList,
  type ContentListRead,
} from '../content/contentService'
import {
  CONTENT_POLL_MS,
  contentKeys,
  useContentActions,
} from '../content/useContentData'
import { ContentApiError, type ContentListFilters, type StaffOutletDto } from '../content/types'
import {
  BOARD_CHANNEL,
  MAX_FEATURED_REORDER,
  buildBoard,
  movedIds,
  sameOrder,
  type Board,
  type MoveDirection,
} from './boardModel'
import { reorderFeatured } from './reorderService'

export const BOARD_FILTERS: Pick<ContentListFilters, 'channel' | 'outletId' | 'status' | 'kind'> = {
  channel: BOARD_CHANNEL,
  outletId: '',
  status: 'published',
  kind: '',
}

export const STALE_BOARD_MESSAGE =
  'Nothing was changed. A story was retracted or the order was changed by someone else. '
  + 'The board has been refreshed.'
export const FORBIDDEN_MESSAGE =
  'Nothing was changed. Only controllers can change Top Stories once the exercise is staged.'
export const FAILED_MESSAGE = 'The change could not be saved. The board has been refreshed.'
export const TRUNCATED_MESSAGE =
  `Nothing was changed. The board reads only the ${CONTENT_LIST_LIMIT} most recently created `
  + 'published stories, so pinning or reordering could displace an older one.'
export const UNREADABLE_MESSAGE =
  'Nothing was changed. Some stories could not be read, so reordering could unpin one of them.'
export const TOO_MANY_PINS_MESSAGE =
  `Nothing was changed. No more than ${MAX_FEATURED_REORDER} pinned stories can be reordered. `
  + 'Unpin some, then try again.'

export const UNSHOWN_PIN_MESSAGE =
  'Nothing was changed. A pinned story is not shown on this board, so reordering could unpin it.'
export const BUSY_MESSAGE = 'Another change is still saving. Try again when it has finished.'

/** A burst of publish / revise frames costs at most one re-read per this window. */
export const BOARD_REFETCH_WINDOW_MS = 1000

export interface BoardNotice {
  readonly tone: 'ok' | 'warn'
  readonly text: string
  /** Changes with every notice, so the same words are announced again. */
  readonly seq: number
}

/** What the board must show once a command has landed (used to place focus). */
export interface BoardCommandResult {
  readonly ok: boolean
}

export interface UseTopStoriesBoardOptions {
  /** Stream controls (tests inject a connection). Must be stable references. */
  readonly stream?: Pick<UseChannelStreamOptions, 'connection' | 'scheduleFrame'>
}

function failureMessage(error: unknown): string {
  if (error instanceof ContentApiError) {
    if (error.kind === 'conflict' || error.kind === 'notFound') return STALE_BOARD_MESSAGE
    if (error.kind === 'forbidden' || error.kind === 'unauthorized') return FORBIDDEN_MESSAGE
  }
  return FAILED_MESSAGE
}

export function useTopStoriesBoard({ stream }: UseTopStoriesBoardOptions = {}) {
  const { exerciseId } = useExerciseContext()
  const client = useQueryClient()
  // Under the authoring list's key (so its invalidations reach it), with its own data shape.
  const boardKey = useMemo(
    () => [...contentKeys.list(exerciseId, BOARD_FILTERS), 'board'] as const,
    [exerciseId],
  )
  const list = useQuery<ContentListRead>({
    queryKey: boardKey,
    queryFn: () => readContentList(BOARD_FILTERS),
    refetchInterval: CONTENT_POLL_MS,
    staleTime: 0,
  })
  // Polled here only: a switched-off outlet changes what leads, and no frame says so.
  const outlets = useQuery<StaffOutletDto[]>({
    queryKey: [...contentKeys.outlets(exerciseId), 'board'],
    queryFn: () => getContentService().outlets(),
    refetchInterval: CONTENT_POLL_MS,
    staleTime: 0,
  })
  const actions = useContentActions()

  const disabledOutletIds = useMemo(
    () => new Set((outlets.data ?? []).filter(outlet => !outlet.enabled).map(outlet => outlet.id)),
    [outlets.data],
  )
  const board: Board = useMemo(
    () => buildBoard(list.data?.items ?? [], disabledOutletIds),
    [list.data, disabledOutletIds],
  )

  const reread = useCallback(
    () => client.invalidateQueries({ queryKey: contentKeys.all(exerciseId) }),
    [client, exerciseId],
  )

  const scheduler = useRef<RefetchScheduler | null>(null)
  useEffect(() => {
    const created = createRefetchScheduler(client, boardKey, BOARD_REFETCH_WINDOW_MS)
    scheduler.current = created
    return () => created.dispose()
  }, [client, boardKey])
  const refetchSoon = () => scheduler.current?.schedule()

  useChannelStream({
    ...stream,
    channelId: BOARD_CHANNEL,
    onPublished: refetchSoon,
    onRevised: refetchSoon,
    onResync: refetchSoon,
    onRetracted: frame => {
      // Cancel first: a read already in flight could put the retracted row back.
      void client.cancelQueries({ queryKey: boardKey }).then(() => {
        client.setQueryData<ContentListRead>(boardKey, read => read && {
          ...read,
          items: read.items.filter(row => row.id !== frame.id),
        })
        refetchSoon()
      })
    },
  })

  const [notice, setNotice] = useState<BoardNotice | null>(null)
  const [busy, setBusy] = useState(false)
  const running = useRef(false)
  /** Presses ignored since the running command started (the count re-announces each one). */
  const [ignored, setIgnored] = useState(0)

  /** Runs one command; `work` returns the success words, or a refusal it decided itself. */
  const run = useCallback(async (
    work: () => Promise<{ readonly ok: boolean; readonly text: string }>,
  ): Promise<BoardCommandResult> => {
    if (running.current) {
      setIgnored(count => count + 1)
      return { ok: false }
    }
    running.current = true
    setBusy(true)
    let outcome: { readonly ok: boolean; readonly text: string }
    try {
      outcome = await work()
    } catch (error) {
      outcome = { ok: false, text: failureMessage(error) }
    }
    try {
      await reread()
      // React Query tells the board about new rows on a zero timer: let it, so the notice and
      // the re-read rows reach the screen together (focus is placed on that render).
      await new Promise(resolve => setTimeout(resolve, 0))
    } finally {
      running.current = false
      setBusy(false)
      setIgnored(0)
      setNotice(previous => ({
        tone: outcome.ok ? 'ok' : 'warn',
        text: outcome.text,
        seq: (previous?.seq ?? 0) + 1,
      }))
    }
    return { ok: outcome.ok }
  }, [reread])

  const pin = useCallback((item: ChannelContentStaffDto) => run(async () => {
    const { items: rows, rawCount } = await readContentList(BOARD_FILTERS)
    if (rawCount >= CONTENT_LIST_LIMIT) return { ok: false, text: TRUNCATED_MESSAGE }
    const current = rows.find(row => row.id === item.id)
    if (current?.status !== 'published') return { ok: false, text: STALE_BOARD_MESSAGE }
    const rank = current.featuredRank ?? buildBoard(rows).nextRank
    await actions.feature(item.id, rank)
    return { ok: true, text: `Pinned "${item.headline}" at rank ${rank}.` }
  }), [actions, run])

  const unpin = useCallback((item: ChannelContentStaffDto) => run(async () => {
    await actions.feature(item.id, null)
    return { ok: true, text: `Unpinned "${item.headline}".` }
  }), [actions, run])

  const move = useCallback((item: ChannelContentStaffDto, direction: MoveDirection) => {
    const shown = board.pinned.map(row => row.item.id)
    const next = movedIds(shown, item.id, direction)
    if (next === null) return Promise.resolve<BoardCommandResult>({ ok: false })
    return run(async () => {
      const { items: rows, rawCount } = await readContentList(BOARD_FILTERS)
      if (rawCount >= CONTENT_LIST_LIMIT) return { ok: false, text: TRUNCATED_MESSAGE }
      if (rows.length < rawCount) return { ok: false, text: UNREADABLE_MESSAGE }
      const current = buildBoard(rows).pinned.map(row => row.item.id)
      if (!sameOrder(current, shown)) return { ok: false, text: STALE_BOARD_MESSAGE }
      const featured = rows.filter(row => row.featuredRank !== null).length
      if (featured !== current.length) return { ok: false, text: UNSHOWN_PIN_MESSAGE }
      try {
        await reorderFeatured(next)
      } catch (error) {
        const tooMany = error instanceof ContentApiError && error.kind === 'invalid'
          && next.length > MAX_FEATURED_REORDER
        if (!tooMany) throw error
        return { ok: false, text: TOO_MANY_PINS_MESSAGE }
      }
      return {
        ok: true,
        text: `Moved "${item.headline}" ${direction} to position ${next.indexOf(item.id) + 1} `
          + `of ${next.length}.`,
      }
    })
  }, [board, run])

  return {
    board,
    // `errorUpdateCount`: a retry of a read that never succeeded goes back to "pending".
    loading: list.isPending && list.errorUpdateCount === 0,
    loadFailed: list.data === undefined && list.errorUpdateCount > 0,
    failed: list.isError,
    outletsUnknown: outlets.isError
      || (outlets.data === undefined && outlets.errorUpdateCount > 0),
    truncated: (list.data?.rawCount ?? 0) >= CONTENT_LIST_LIMIT,
    busy,
    notice,
    ignored,
    pin,
    unpin,
    move,
  }
}
