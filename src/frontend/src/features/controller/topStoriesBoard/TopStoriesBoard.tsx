/**
 * features/controller/topStoriesBoard/TopStoriesBoard.tsx
 * ---------------------------------------------------------------------------
 * The console's Top Stories board (exercise-portal story 22, #785; PRT-004, XC-004): what the
 * portal leads with, across all news outlets, and the pins that steer it. STAFF world: COBRA,
 * FontAwesome, MUI 9 `sx`-only. It renders no participant styling.
 *
 *   On the portal   the pinned stories in rank order, a labelled divider, then the most recent
 *                   stories that fill the rest of the portal's slots. The first story
 *                   participants get is marked "Lead".
 *   Add             every published, unpinned News story, with Pin.
 *
 * A non-controller (a planner: the server's feature routes are controller-only) sees the same
 * board with no buttons. Buttons are real buttons (keyboard-operable); they stay enabled while a
 * command runs so focus is never dropped, and a second press is ignored. Outcomes, including a
 * refused (409) change, are one visible polite status line.
 *
 * Each pin, unpin and reorder is audited by the server (F07 emits the telemetry event), so no
 * client telemetry is emitted here.
 */

import { useLayoutEffect, useRef } from 'react'
import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faArrowDown,
  faArrowUp,
  faCircleCheck,
  faClock,
  faEye,
  faThumbtack,
  faThumbtackSlash,
  faTriangleExclamation,
} from '@fortawesome/free-solid-svg-icons'
import type { ChannelContentStaffDto } from '@/features/channels/contract'
import { useCanControl } from '../access'
import { ContentButton } from '../content/ContentButton'
import { BoardStoryRow } from './BoardStoryRow'
import { PORTAL_SLOTS, movedIds, sameOrder, type BoardRow, type MoveDirection } from './boardModel'
import { useTopStoriesBoard, type UseTopStoriesBoardOptions } from './useTopStoriesBoard'

export type TopStoriesBoardProps = UseTopStoriesBoardOptions

/** Where focus goes once the board shows a command's result. */
interface PendingFocus {
  readonly ready: (pinnedIds: readonly string[]) => boolean
  /** Test ids, in order of preference; the first present and enabled control takes focus. */
  readonly targets: readonly string[]
}

const LIST_SX = { listStyle: 'none', m: 0, p: 0, display: 'flex', flexDirection: 'column', gap: 1 } as const
const HEADING_SX = { m: 0, fontSize: 16, fontWeight: 800 } as const

function hiddenReason(row: BoardRow): string | null {
  if (row.outletOff) return 'Outlet off: not on the portal'
  return row.onPortal ? null : `Below the portal's ${PORTAL_SLOTS} stories`
}

export function TopStoriesBoard({ stream }: TopStoriesBoardProps) {
  const canControl = useCanControl()
  const { board, loading, failed, truncated, busy, notice, pin, unpin, move } =
    useTopStoriesBoard({ stream })
  const rootRef = useRef<HTMLDivElement>(null)
  const pendingFocus = useRef<PendingFocus | null>(null)
  const pinnedIds = board.pinned.map(row => row.item.id)

  // A reordered or re-homed row loses DOM focus: put it back once the new rows are on screen.
  useLayoutEffect(() => {
    const pending = pendingFocus.current
    if (pending === null || busy || !pending.ready(pinnedIds)) return
    for (const testId of pending.targets) {
      const control = rootRef.current?.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)
      if (control && !control.disabled) {
        control.focus()
        pendingFocus.current = null
        return
      }
    }
  })

  const onMove = async (item: ChannelContentStaffDto, direction: MoveDirection) => {
    const expected = movedIds(pinnedIds, item.id, direction)
    if (expected === null) return
    const other = direction === 'up' ? 'down' : 'up'
    const { ok } = await move(item, direction)
    if (ok) {
      pendingFocus.current = {
        ready: ids => sameOrder(ids, expected),
        targets: [`move-${direction}-${item.id}`, `move-${other}-${item.id}`],
      }
    }
  }

  const onPin = async (item: ChannelContentStaffDto) => {
    const { ok } = await pin(item)
    if (ok) {
      pendingFocus.current = { ready: ids => ids.includes(item.id), targets: [`unpin-${item.id}`] }
    }
  }

  const onUnpin = async (item: ChannelContentStaffDto) => {
    const { ok } = await unpin(item)
    if (ok) {
      pendingFocus.current = { ready: ids => !ids.includes(item.id), targets: [`pin-${item.id}`] }
    }
  }

  return (
    <Box
      ref={rootRef}
      data-testid="top-stories-board"
      aria-busy={busy}
      sx={{ display: 'flex', flexDirection: 'column', gap: 2, p: 2, maxWidth: 1100, mx: 'auto', width: '100%' }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, flexWrap: 'wrap' }}>
        <Box component="h1" sx={{ m: 0, fontSize: 22, fontWeight: 800 }}>Top Stories board</Box>
        {!canControl ? (
          <Box
            component="span"
            data-testid="view-only-note"
            sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75, fontSize: 12, fontWeight: 700 }}
          >
            <FontAwesomeIcon icon={faEye} aria-hidden="true" />
            View only. Only a controller can pin or reorder.
          </Box>
        ) : null}
      </Box>

      <Box role="status" aria-live="polite" data-testid="board-notice" sx={{ fontSize: 13 }}>
        {notice !== null ? (
          <Box
            key={notice.seq}
            component="span"
            data-tone={notice.tone}
            sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75, fontWeight: 700 }}
          >
            <FontAwesomeIcon
              icon={notice.tone === 'ok' ? faCircleCheck : faTriangleExclamation}
              aria-hidden="true"
            />
            {notice.text}
          </Box>
        ) : null}
      </Box>

      {failed ? (
        <Box role="alert" data-testid="board-error" sx={{ fontSize: 13 }}>
          The stories could not be refreshed. Showing the last board; trying again.
        </Box>
      ) : null}
      {truncated ? (
        <Box data-testid="board-truncated" sx={{ fontSize: 12, color: 'text.secondary' }}>
          The board reads only the most recently created stories, not the most recently
          published, so some may be missing from it. Reordering is off.
        </Box>
      ) : null}

      <Box component="section" aria-labelledby="board-portal-heading" sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
        <Box component="h2" id="board-portal-heading" sx={HEADING_SX}>On the portal</Box>
        <Box sx={{ fontSize: 12, color: 'text.secondary' }}>
          {`Participants see the first ${PORTAL_SLOTS} stories in this order.`}
        </Box>
        {loading ? (
          <Box sx={{ fontSize: 14 }}>Loading stories…</Box>
        ) : null}
        {!loading && board.pinned.length === 0 ? (
          <Box data-testid="board-no-pins" sx={{ fontSize: 14, color: 'text.secondary' }}>
            No pinned stories. The portal leads with the most recent.
          </Box>
        ) : null}
        <Box component="ol" aria-label="Pinned stories" sx={LIST_SX}>
          {board.pinned.map((row, index) => {
            const { item } = row
            return (
              <BoardStoryRow
                key={item.id}
                testId="pinned-row"
                item={item}
                isLead={row.isLead}
                hiddenReason={hiddenReason(row)}
                actions={canControl ? (
                  <>
                    <ContentButton
                      label="Move up"
                      ariaLabel={`Move up: ${item.headline}`}
                      icon={faArrowUp}
                      disabled={index === 0}
                      testId={`move-up-${item.id}`}
                      onClick={() => void onMove(item, 'up')}
                    />
                    <ContentButton
                      label="Move down"
                      ariaLabel={`Move down: ${item.headline}`}
                      icon={faArrowDown}
                      disabled={index === board.pinned.length - 1}
                      testId={`move-down-${item.id}`}
                      onClick={() => void onMove(item, 'down')}
                    />
                    <ContentButton
                      label="Unpin"
                      ariaLabel={`Unpin: ${item.headline}`}
                      icon={faThumbtackSlash}
                      testId={`unpin-${item.id}`}
                      onClick={() => void onUnpin(item)}
                    />
                  </>
                ) : null}
              />
            )
          })}
        </Box>

        <Box
          data-testid="board-divider"
          sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 1, borderTop: '2px dashed', borderColor: 'divider', pt: 1 }}
        >
          <FontAwesomeIcon icon={faClock} aria-hidden="true" />
          <Box component="h3" sx={{ m: 0, fontSize: 13, fontWeight: 800 }}>
            Automatic: most recent stories (not pinned)
          </Box>
        </Box>
        {!loading && board.fallback.length === 0 ? (
          <Box data-testid="board-no-fallback" sx={{ fontSize: 14, color: 'text.secondary' }}>
            No other story fills a place on the portal.
          </Box>
        ) : null}
        <Box component="ol" aria-label="Automatic stories" sx={LIST_SX}>
          {board.fallback.map(row => (
            <BoardStoryRow key={row.item.id} testId="fallback-row" item={row.item} isLead={row.isLead} />
          ))}
        </Box>
      </Box>

      {canControl ? (
        <Box component="section" aria-labelledby="board-add-heading" data-testid="board-add" sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
          <Box component="h2" id="board-add-heading" sx={HEADING_SX}>Add to Top Stories</Box>
          {!loading && board.addable.length === 0 ? (
            <Box sx={{ fontSize: 14, color: 'text.secondary' }}>
              Every published news story is already pinned, or none is published.
            </Box>
          ) : null}
          <Box component="ul" aria-label="Stories that can be pinned" sx={LIST_SX}>
            {board.addable.map(item => (
              <BoardStoryRow
                key={item.id}
                testId="add-row"
                item={item}
                actions={
                  <ContentButton
                    kind="primary"
                    label="Pin"
                    ariaLabel={`Pin: ${item.headline}`}
                    icon={faThumbtack}
                    testId={`pin-${item.id}`}
                    onClick={() => void onPin(item)}
                  />
                }
              />
            ))}
          </Box>
        </Box>
      ) : null}
    </Box>
  )
}
