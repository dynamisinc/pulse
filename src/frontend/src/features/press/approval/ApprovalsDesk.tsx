/**
 * features/press/approval/ApprovalsDesk.tsx
 * ---------------------------------------------------------------------------
 * THE WIRE ROOM'S DESK STRIP (press-room story 10; D4-007 #3), mounted by the press channel
 * above every press page:
 *
 *  - "Approvals (n)", a wire-internal badge, for an approver only ("(0)" when idle; the server
 *    says who is one; no platform push);
 *  - the author's own returned releases ("Returned for revision"), each linking to its sheet;
 *  - a polite live region that announces newly arrived requests, coalesced under burst.
 *
 * The first answer is the baseline: what was already waiting is not announced. `hidden` keeps
 * the announcer running on the approval pages, which show the list themselves. `silent` turns
 * it off where the page has its own arrival announcer (story 09's wire and newsroom lists), so
 * only one region speaks.
 *
 * World: participant. CSS Module over skin variables, FontAwesome, no COBRA, no MUI.
 */

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faClipboardCheck, faRotateLeft } from '@fortawesome/free-solid-svg-icons'
import { useExerciseContext } from '@/core/exerciseContext'
import { OutletSkinScope } from '@/features/channels/skin'
import { useCanWrite } from '@/features/participant-shell/writeGate'
import { composePath } from '../pages/composePath'
import { APPROVALS_PATH } from './approvalPath'
import { DeskAnnouncer } from './DeskAnnouncer'
import type { DeskSink } from './deskAnnounce'
import { useApprovalInbox, useReturnedReleases } from './useApprovals'
import styles from './approval.module.css'

const WIRE_ROOM_OUTLET = { slug: 'wire-room', skinKey: 'wire-room', skinOverrides: null } as const
/** The strip polls slower than the approval pages themselves (load). */
export const DESK_POLL_MS = 45_000

export interface ApprovalsDeskProps {
  /** Announce only (the approval pages). */
  readonly hidden?: boolean
  /** The page announces its own arrivals: mount no region here. */
  readonly silent?: boolean
  /** The release whose sheet is open: its own row is not repeated above it. */
  readonly openReleaseId?: string | null
  /** The page's own polite region, when it has one. */
  readonly sink?: DeskSink | null
}

export function ApprovalsDesk(props: ApprovalsDeskProps) {
  const { exerciseId } = useExerciseContext()
  return <Desk key={exerciseId} {...props} />
}

function Desk({
  hidden = false, silent = false, openReleaseId = null, sink = null,
}: ApprovalsDeskProps) {
  const inbox = useApprovalInbox(DESK_POLL_MS)
  // Returned rows lead into the sheet, so they go after EndEx (the approver badge is a read).
  const canWrite = useCanWrite()
  const returned = useReturnedReleases(DESK_POLL_MS)
    .filter(r => canWrite && r.id !== openReleaseId)
  const [arrivals, setArrivals] = useState<
    { readonly seen: ReadonlySet<string> | null, readonly count: number }
  >({ seen: null, count: 0 })

  // Count request ids not seen before (React's adjust-state-during-render pattern).
  const pending = inbox.data?.pending
  if (pending !== undefined) {
    const fresh = pending.filter(p => arrivals.seen?.has(p.approvalId) !== true)
    if (arrivals.seen === null || fresh.length > 0) {
      setArrivals({
        seen: new Set([...(arrivals.seen ?? []), ...pending.map(p => p.approvalId)]),
        count: arrivals.seen === null ? 0 : arrivals.count + fresh.length,
      })
    }
  }

  const waiting = pending?.length ?? 0
  const hasInbox = inbox.data?.isApprover === true
  const show = !hidden && (hasInbox || returned.length > 0)
  return (
    <>
      {silent ? null : <DeskAnnouncer arrivals={arrivals.count} sink={sink} />}
      {!show
        ? null
        : (
          <OutletSkinScope outlet={WIRE_ROOM_OUTLET}>
            <nav className={styles.desk} aria-label="Wire desk" data-testid="approvals-desk">
              {hasInbox
                ? (
                  <Link className={styles.badge} to={APPROVALS_PATH}>
                    <FontAwesomeIcon icon={faClipboardCheck} aria-hidden="true" />
                    <span>{`Approvals (${waiting})`}</span>
                  </Link>
                )
                : null}
              {returned.map(release => (
                <Link key={release.id} className={styles.returnedRow} to={composePath(release.id)}>
                  <FontAwesomeIcon icon={faRotateLeft} aria-hidden="true" />
                  <span>{`Returned for revision: ${release.headline}`}</span>
                </Link>
              ))}
            </nav>
          </OutletSkinScope>
        )}
    </>
  )
}
