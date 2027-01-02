/**
 * features/press/approval/ApprovalReview.tsx
 * ---------------------------------------------------------------------------
 * `/press/approvals/:releaseId` (press-room story 10; PRS-021, D4-007): the release on its
 * letterhead, what changed since an approver last saw it, the wire record, and the two
 * decisions (`ReviewActions`): approve (one confirm) or return with a REQUIRED note (one
 * confirm). The same view whoever the approver is, a controller playing the role included
 * (C-1): it renders from the DTO alone and branches on no role. No inline PDF: the attachment
 * is a download link (name and size) to its signed URL, or its name and size alone when the URL
 * is missing or unsafe.
 *
 * The body reaches the DOM only through `SanitizedBody` (NFR-004).
 *
 * ONE POLITE REGION (`review-live`), owned here and mounted across loading, failure, the loaded
 * review and a refusal; `ReviewActions` speaks through it.
 *
 * World: participant. CSS Module over skin variables, FontAwesome, no COBRA, no MUI.
 */

import { useEffect, useId, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faArrowLeft, faFilePdf } from '@fortawesome/free-solid-svg-icons'
import { useScenarioTime } from '@/core/clock'
import { useExerciseContext } from '@/core/exerciseContext'
import { ContentMedia, SanitizedBody } from '@/features/channels/primitives'
import { usePressRegion } from '../shared/usePressRegion'
import { formatBytes } from '../composer/sheet/draftModel'
import type { ContentMediaDto } from '@/features/channels/contract'
import type { ReleaseDocumentDto } from '../contract'
import { safeDocumentHref } from '../release/documentHref'
import { ApprovalFrame } from './ApprovalFrame'
import { APPROVALS_PATH } from './approvalPath'
import {
  STATUS_TEXT,
  decisionText,
  requestedTimingText,
  waitingText,
} from './approvalText'
import type {
  ApprovalDecisionDto,
  ApprovalDetailDto,
} from './approvalContract'
import { DraftDiff } from './DraftDiff'
import { ReviewActions } from './ReviewActions'
import { ReviewLetterhead } from './ReviewLetterhead'
import {
  askedFor,
  changesSinceReview,
  hasChanged,
  imagesChanged,
  shownOf,
} from './reviewedChanges'
import { useApprovalReview } from './useApprovals'
import { WireRecord } from './WireRecord'
import styles from './approval.module.css'

const NOT_WAITING = 'That release is not waiting for your approval.'
const NOT_OPENED = 'The release did not open.'

export function ApprovalReview({ releaseId }: { readonly releaseId: string }) {
  const { exerciseId } = useExerciseContext()
  // A switch of release or exercise starts clean: no note or result carries over.
  return <Review key={`${exerciseId}/${releaseId}`} releaseId={releaseId} />
}

function Review({ releaseId }: { readonly releaseId: string }) {
  const review = useApprovalReview(releaseId)
  const status = (review.error as { status?: unknown } | null)?.status
  const gone = status === 404 || status === 403
  const [decided, setDecided] = useState<ApprovalDecisionDto | null>(null)
  const { timeZone } = useExerciseContext()
  // Once a decision is known, a later refusal must not wipe it off the page.
  const keep = decided !== null && review.data !== undefined
  const refused = gone && !keep
  const failed = review.data === undefined && review.isError
  const { announce, region } = usePressRegion({
    testId: 'review-live',
    say: refused ? NOT_WAITING : failed ? NOT_OPENED : '',
  })

  useEffect(() => {
    document.title = 'Review release \u00b7 The Wire Room'
  }, [])

  return (
    <ApprovalFrame>
      <p>
        <Link className={styles.back} to={APPROVALS_PATH}>
          <FontAwesomeIcon icon={faArrowLeft} aria-hidden="true" />
          <span>All approvals</span>
        </Link>
      </p>
      <main>
        <h1 className={styles.title}>Review release</h1>
        {region}
        {refused
          ? (
            <>
              {decided === null
                ? null
                : decisionText(decided, timeZone).map(line => <p key={line}>{line}</p>)}
              <p className={styles.notice}>{NOT_WAITING}</p>
            </>
          )
          : review.data === undefined
            ? review.isError
              ? (
                <div>
                  <p className={styles.notice}>{NOT_OPENED}</p>
                  <button type="button" className={styles.secondary} onClick={() => void review.refetch()}>
                    Try again
                  </button>
                </div>
              )
              : <p className={styles.notice}>Opening the release.</p>
            : (
              <Loaded
                detail={review.data}
                decided={decided}
                onDecided={setDecided}
                announce={announce}
              />
            )}
      </main>
    </ApprovalFrame>
  )
}

interface LoadedProps {
  readonly detail: ApprovalDetailDto
  readonly decided: ApprovalDecisionDto | null
  readonly onDecided: (decision: ApprovalDecisionDto) => void
  readonly announce: (text: string) => void
}

function Loaded({ detail, decided, onDecided, announce }: LoadedProps) {
  const { timeZone } = useExerciseContext()
  const { now } = useScenarioTime(timeZone, 15_000)
  const { approval, release, diff, audit } = detail
  const { contact, dateline, document, org } = release.payload
  const pending = approval.status === 'pending'
  // The copy this approver has read. A later, different one must be acknowledged first.
  const [reviewed, setReviewed] = useState(() => shownOf(detail))
  const contentMoved = hasChanged(reviewed.release, release)
  const requestMoved = reviewed.asked !== askedFor(approval)
  const resubmitted = reviewed.approvalId !== approval.approvalId
  const changed = pending && (contentMoved || requestMoved || resubmitted)
  const statusRef = useRef<HTMLSpanElement>(null)
  const acknowledgeRef = useRef<HTMLButtonElement>(null)
  const paperRef = useRef<HTMLElement>(null)
  // The controls below are about to vanish: bring the approver to what changed.
  useEffect(() => {
    if (changed) acknowledgeRef.current?.focus()
  }, [changed])
  const images = release.media.filter(m => m.kind === 'image')
  return (
    <>
      <p className={styles.meta}>
        <span>{`Submitted by ${approval.requestedBy?.displayName ?? 'an author'}`}</span>
        {pending
          ? <span>{waitingText(approval.requestedScenarioTime, now.getTime())}</span>
          : (
            <span ref={statusRef} tabIndex={-1} data-testid="approval-status">
              {STATUS_TEXT[approval.status]}
            </span>
          )}
      </p>
      <p className={styles.requested}>
        {`Requested: ${requestedTimingText(approval.timing, timeZone)}; ${approval.crossPost ? 'with a social post' : 'no social post'}`}
      </p>
      {approval.crossPost && approval.crossPostText !== null
        ? (
          <section className={styles.socialPost} data-testid="social-post" aria-label="Social post">
            <h2 className={styles.kicker}>Social post, exactly as written</h2>
            <p className={styles.socialText}>{approval.crossPostText}</p>
          </section>
        )
        : null}

      {changed
        ? (
          <div data-testid="changed-since-review">
            {contentMoved
              ? (
                <DraftDiff
                  diff={changesSinceReview(
                    reviewed.release, release, approval.requestedScenarioTime,
                  )}
                  imagesChanged={imagesChanged(reviewed.release, release)}
                  title="Changed while you were reviewing"
                  caption="Compared with the copy you were reading."
                />
              )
              : null}
            {requestMoved
              ? (
                <p className={styles.notice}>
                  The requested timing or social post changed while you were reviewing. Read them
                  above.
                </p>
              )
              : null}
            {resubmitted && !contentMoved && !requestMoved
              ? (
                <p className={styles.notice}>
                  The author submitted this release again while you were reviewing.
                </p>
              )
              : null}
            <button
              ref={acknowledgeRef}
              type="button"
              className={styles.secondary}
              onClick={() => {
                setReviewed(shownOf(detail))
                // The button goes with the notice: keep focus on the release.
                paperRef.current?.focus()
              }}
            >
              I have read the changes
            </button>
          </div>
        )
        : null}

      <DraftDiff diff={diff} />

      <article
        ref={paperRef}
        tabIndex={-1}
        className={styles.paper}
        aria-label="The release"
        data-testid="review-paper"
      >
        <ReviewLetterhead name={org.name} letterhead={release.letterhead} />
        {dateline === null ? null : <p className={styles.dateline}>{dateline}</p>}
        <h2 className={styles.headline}>{release.headline}</h2>
        {release.bodyHtml === '' ? null : <SanitizedBody bodyHtml={release.bodyHtml} />}
        {images.map(media => <ContentMedia key={media.id} media={media} />)}
        {document === null ? null : <ReviewAttachment document={document} media={release.media} />}
        {contact === null
          ? null
          : (
            <div className={styles.contact}>
              <h3 className={styles.kicker}>Press contact</h3>
              <p>{[contact.name, contact.title, contact.phone, contact.email].filter(Boolean).join(' \u00b7 ')}</p>
            </div>
          )}
      </article>

      <ReviewActions
        detail={detail}
        unread={changed}
        decided={decided}
        onDecided={onDecided}
        statusRef={statusRef}
        announce={announce}
      />
      <WireRecord entries={audit} />
    </>
  )
}

/**
 * The release's PDF on the review paper: a link to its signed URL (the release page's safe-URL
 * rule), named by its own visible text (WCAG 2.5.3), or the plain name and size when there is no
 * safe URL. Opens in a new tab, so the review keeps its place.
 */
function ReviewAttachment({ document: file, media }: {
  readonly document: ReleaseDocumentDto
  readonly media: readonly ContentMediaDto[]
}) {
  const newTabId = useId()
  const href = safeDocumentHref(file, media)
  const size = formatBytes(file.sizeBytes)
  return (
    <p className={styles.attachment} data-testid="review-attachment">
      <FontAwesomeIcon icon={faFilePdf} aria-hidden="true" />
      {href === undefined
        ? <span>{`Attachment: ${file.fileName} (${size})`}</span>
        : (
          <>
            <a
              className={styles.link}
              href={href}
              download={file.fileName}
              // `download` is ignored cross-origin (signed URLs): never replace the review's tab.
              target="_blank"
              rel="noopener noreferrer"
              aria-describedby={newTabId}
            >
              {`Download PDF: ${file.fileName} (${size})`}
            </a>
            <span id={newTabId} className={styles.srOnly}>(opens in a new tab)</span>
          </>
        )}
    </p>
  )
}
