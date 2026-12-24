/**
 * features/press/approval/ApprovalsBadge.tsx
 * ---------------------------------------------------------------------------
 * "Approvals (n)" (press-room story 10; D4-007 #3): the wire-internal badge, shown to an
 * approver only ("(0)" when idle; the server says who is one). It sits in the Wire Room header,
 * and on the desk strip of the pages that have no such header. No platform push.
 *
 * World: participant. CSS Module over skin variables, FontAwesome, no COBRA, no MUI.
 */

import { Link } from 'react-router-dom'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faClipboardCheck } from '@fortawesome/free-solid-svg-icons'
import { APPROVALS_PATH } from './approvalPath'
import { DESK_POLL_MS, useApprovalInbox } from './useApprovals'
import styles from './approval.module.css'

export function ApprovalsBadge() {
  // The desk strip reads the inbox on every press page: reuse its answer.
  const inbox = useApprovalInbox(DESK_POLL_MS, { fresh: false })
  if (inbox.data?.isApprover !== true) return null
  return (
    <Link className={styles.badge} to={APPROVALS_PATH}>
      <FontAwesomeIcon icon={faClipboardCheck} aria-hidden="true" />
      <span>{`Approvals (${inbox.data.pending.length})`}</span>
    </Link>
  )
}
