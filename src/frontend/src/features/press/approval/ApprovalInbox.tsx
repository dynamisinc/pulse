/**
 * features/press/approval/ApprovalInbox.tsx
 * ---------------------------------------------------------------------------
 * `/press/approvals` (press-room story 10; PRS-021, D4-007): the releases waiting on this
 * person (org, headline, author, "waiting 12m" in scenario time), oldest first, and the
 * wire-internal notices of cancelled embargoes (D4-002). Polled. A person nothing is routed to
 * sees an empty list: the server answers the same for both.
 *
 * ONE POLITE REGION: while the list is not there, `PageAnnouncer` speaks; once it is, the desk's
 * own announcer is the page's region.
 *
 * World: participant. CSS Module over skin variables, FontAwesome, no COBRA, no MUI.
 */

import { useEffect } from 'react'
import { Link } from 'react-router-dom'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faBan, faHourglassHalf } from '@fortawesome/free-solid-svg-icons'
import { useScenarioTime } from '@/core/clock'
import { useExerciseContext } from '@/core/exerciseContext'
import { PageAnnouncer } from '../shared/PageAnnouncer'
import { approvalPath } from './approvalPath'
import { ApprovalFrame } from './ApprovalFrame'
import { describeTime, waitingText } from './approvalText'
import { useApprovalInbox } from './useApprovals'
import styles from './approval.module.css'

const WAITING_REFRESH_MS = 15_000
const NOT_OPENED = 'The approval list did not open.'

export function ApprovalInbox() {
  const { timeZone } = useExerciseContext()
  const { now } = useScenarioTime(timeZone, WAITING_REFRESH_MS)
  const inbox = useApprovalInbox()

  useEffect(() => {
    document.title = 'Approvals \u00b7 The Wire Room'
  }, [])

  const pending = inbox.data?.pending ?? []
  const notices = inbox.data?.notices ?? []
  return (
    <ApprovalFrame>
      <main>
        <h1 className={styles.title}>Approvals</h1>
        {inbox.data === undefined
          ? <PageAnnouncer say={inbox.isError ? NOT_OPENED : ''} />
          : null}
        {inbox.data === undefined
          ? inbox.isError
            ? (
              <div>
                <p className={styles.notice}>{NOT_OPENED}</p>
                <button type="button" className={styles.secondary} onClick={() => void inbox.refetch()}>
                  Try again
                </button>
              </div>
            )
            : <p className={styles.notice}>Opening the approval list.</p>
          : (
            <>
              {pending.length === 0
                ? <p className={styles.notice}>Nothing is waiting for your approval.</p>
                : (
                  <ul className={styles.list} aria-label="Releases waiting for approval">
                    {pending.map(item => (
                      <li key={item.approvalId} className={styles.row} data-testid="approval-row">
                        <p className={styles.kicker}>{item.orgName}</p>
                        <h2 className={styles.rowHeadline}>
                          <Link className={styles.link} to={approvalPath(item.releaseId)}>
                            {item.headline}
                          </Link>
                        </h2>
                        <p className={styles.meta}>
                          <span>{item.requestedBy?.displayName ?? 'An author'}</span>
                          <span>
                            <FontAwesomeIcon icon={faHourglassHalf} aria-hidden="true" />{' '}
                            {waitingText(item.requestedScenarioTime, now.getTime())}
                          </span>
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              {notices.length === 0
                ? null
                : (
                  <section aria-label="Cancelled embargoes" className={styles.record}>
                    <h2 className={styles.kicker}>Cancelled embargoes</h2>
                    <ul className={styles.recordList}>
                      {notices.map(notice => (
                        <li key={notice.id} data-testid="approval-notice">
                          <span>
                            <FontAwesomeIcon icon={faBan} aria-hidden="true" />{' '}
                            {`Embargo cancelled${notice.by === null ? '' : ` by ${notice.by.displayName}`}, ${describeTime(notice.scenarioTime, timeZone)}`}
                          </span>
                          <span className={styles.recordNote}>{`${notice.orgName}: ${notice.headline}`}</span>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
            </>
          )}
      </main>
    </ApprovalFrame>
  )
}
