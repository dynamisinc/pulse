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
import { CHANNEL_CONTENT_WRITERS, useCanWriteChannelContent } from '../access'
import { PortalChannelOffNotice } from '../portalSetup/PortalChannelOffNotice'
import { ContentButton } from '../content/ContentButton'
import { BoardStoryRow } from './BoardStoryRow'
import { PORTAL_SLOTS, movedIds, type BoardRow, type MoveDirection } from './boardModel'
import {
  BUSY_MESSAGE,
  useTopStoriesBoard,
  type UseTopStoriesBoardOptions,
} from './useTopStoriesBoard'

export type TopStoriesBoardProps = UseTopStoriesBoardOptions

/** Where focus goes when a command's result is on screen. Test ids. */
interface FocusPlan {
  /** The control that was pressed: where focus stays on a refusal, if it is still there. */
  readonly pressed: string
  /** After success, in order of preference. */
  readonly targets: readonly string[]
}

const HEADING_ID = 'board-portal-heading'

const LIST_SX = { listStyle: 'none', m: 0, p: 0, display: 'flex', flexDirection: 'column', gap: 1 } as const
const HEADING_SX = { m: 0, fontSize: 16, fontWeight: 800 } as const

function hiddenReason(row: BoardRow): string | null {
  if (row.outletOff) return 'Outlet off: not on the portal'
  return row.onPortal ? null : `Below the portal's ${PORTAL_SLOTS} stories`
}

export function TopStoriesBoard({ stream }: TopStoriesBoardProps) {
  const canControl = useCanWriteChannelContent()
  const {
    board, loading, loadFailed, failed, outletsUnknown, truncated, busy, notice, ignored,
    pin, unpin, move,
  } = useTopStoriesBoard({ stream })
  const rootRef = useRef<HTMLDivElement>(null)
  const focusPlan = useRef<FocusPlan | null>(null)
  const pinnedIds = board.pinned.map(row => row.item.id)

  // A reordered, re-homed or removed row loses DOM focus. Placed ONCE, on the render that carries
  // the command's notice (and its re-read rows), so a later poll can never move focus. Only focus
  // that was lost, or is still on the pressed control, is moved: not one the user has since moved.
  useLayoutEffect(() => {
    const plan = focusPlan.current
    if (plan === null || notice === null) return
    focusPlan.current = null
    const active = document.activeElement
    // A click on unfocusable ground also leaves focus on <body>, so it reads as "lost".
    const lost = active === null || active === document.body
    if (!lost && active.getAttribute('data-testid') !== plan.pressed) return
    const usable = (testId: string): HTMLElement | null => {
      const found = rootRef.current?.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
      return found && !found.matches(':disabled') ? found : null
    }
    const targets = notice.tone === 'ok' ? [...plan.targets, HEADING_ID] : [plan.pressed, HEADING_ID]
    for (const testId of targets) {
      const target = usable(testId)
      if (target !== null) {
        target.focus()
        return
      }
    }
  }, [notice])

  // `??=`: a press ignored because a command is running must not replace that command's plan.
  const onMove = (item: ChannelContentStaffDto, direction: MoveDirection) => {
    if (movedIds(pinnedIds, item.id, direction) === null) return
    const other = direction === 'up' ? 'down' : 'up'
    const pressed = `move-${direction}-${item.id}`
    focusPlan.current ??= { pressed, targets: [pressed, `move-${other}-${item.id}`] }
    void move(item, direction)
  }

  const onPin = (item: ChannelContentStaffDto) => {
    focusPlan.current ??= { pressed: `pin-${item.id}`, targets: [`unpin-${item.id}`] }
    void pin(item)
  }

  const onUnpin = (item: ChannelContentStaffDto) => {
    focusPlan.current ??= { pressed: `unpin-${item.id}`, targets: [`pin-${item.id}`] }
    void unpin(item)
  }

  return (
    <Box
      ref={rootRef}
      data-testid="top-stories-board"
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
            {`View only. ${CHANNEL_CONTENT_WRITERS}`}
          </Box>
        ) : null}
      </Box>

      <PortalChannelOffNotice surface="board" />

      <Box role="status" aria-live="polite" data-testid="board-notice" sx={{ fontSize: 13 }}>
        {ignored > 0 ? (
          <Box
            key={`ignored-${ignored}`}
            component="span"
            data-tone="warn"
            sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75, fontWeight: 700 }}
          >
            <FontAwesomeIcon icon={faClock} aria-hidden="true" />
            {BUSY_MESSAGE}
          </Box>
        ) : notice !== null ? (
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

      {loadFailed ? (
        <Box role="alert" data-testid="board-load-failed" sx={{ fontSize: 14, fontWeight: 700 }}>
          The stories could not be loaded. Trying again.
        </Box>
      ) : null}
      {!loadFailed && outletsUnknown ? (
        <Box
          role="alert"
          data-testid="board-outlets-error"
          sx={{ display: 'flex', alignItems: 'center', gap: 0.75, fontSize: 13 }}
        >
          <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden="true" />
          Outlet settings could not be checked. A story from a switched-off outlet may be shown as
          on the portal.
        </Box>
      ) : null}
      {failed && !loadFailed ? (
        <Box role="alert" data-testid="board-error" sx={{ fontSize: 13 }}>
          The stories could not be refreshed. Showing the last board; trying again.
        </Box>
      ) : null}
      {truncated ? (
        <Box data-testid="board-truncated" sx={{ fontSize: 12, color: 'text.secondary' }}>
          The board reads only the most recently created stories, not the most recently
          published. The Lead and the order shown here may be wrong. Pin and reorder will be
          refused.
        </Box>
      ) : null}

      {loadFailed ? null : (
        <>
          <Box component="section" aria-labelledby={HEADING_ID} aria-busy={busy} sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
            <Box
              component="h2"
              id={HEADING_ID}
              data-testid={HEADING_ID}
              tabIndex={-1}
              sx={HEADING_SX}
            >
              On the portal
            </Box>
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
            <Box component="section" aria-labelledby="board-add-heading" aria-busy={busy} data-testid="board-add" sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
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
        </>
      )}
    </Box>
  )
}
