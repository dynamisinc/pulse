/**
 * features/press/approval/ReviewActions.tsx
 * ---------------------------------------------------------------------------
 * THE TWO DECISIONS (press-room story 10; D4-007). "Approve & release" opens ONE confirm
 * restating organization, headline and timing. "Return for revision" stays disabled, with the
 * reason shown and announced, until the note has text, then opens ONE confirm. Escape and
 * cancel send nothing.
 *
 * The decision carries the VERSION that was reviewed. A decision is never re-sent
 * automatically: when the wire does not answer, the review is re-read to learn what happened.
 * After EndEx or in a read-only session there are no controls (the shell's write gate).
 *
 * World: participant. CSS Module over skin variables, FontAwesome, no COBRA, no MUI.
 */

import { useEffect, useId, useRef, useState, type RefObject } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCircleCheck, faTriangleExclamation } from '@fortawesome/free-solid-svg-icons'
import { isPageIdentityCurrent } from '@/core/auth/tokenStore'
import { scenarioNow } from '@/core/clock'
import { useExerciseContext } from '@/core/exerciseContext'
import { useCanWrite } from '@/features/participant-shell/writeGate'
import { ConfirmReleaseSheet, type ConfirmRow } from '../composer/publish/ConfirmReleaseSheet'
import { pressReleaseKey } from '../data'
import { ApprovalActionError, approveRelease, fetchApprovalDetail, returnRelease } from './approvalApi'
import {
  RETURN_NOTE_MAX,
  type ApprovalDecisionDto,
  type ApprovalDetailDto,
  type ApprovalInboxDto,
} from './approvalContract'
import {
  CHANGED_SINCE_REVIEW_REASON,
  CHANGED_SINCE_SUBMITTED,
  DECISIONS_CLOSED,
  IDENTITY_PROBLEM,
  NOTE_REQUIRED_REASON,
  NOTE_TOO_LONG_REASON,
  MOVED_BEFORE_SEND_PROBLEM,
  NOTHING_SENT_PROBLEM,
  NOT_WAITING_PROBLEM,
  OWN_RELEASE_TEXT,
  STATUS_TEXT,
  STILL_UNKNOWN_PROBLEM,
  approveTimingText,
  decisionRefusalText,
  decisionText,
  isContentChanged,
} from './approvalText'
import {
  approvalInboxKey,
  approvalReviewKey,
  releaseAuditKey,
  returnedReleasesKey,
} from './useApprovals'
import { useDeskArrivals } from './deskAnnounce'
import { differsFromShown, shownOf, type Shown } from './reviewedChanges'
import styles from './approval.module.css'

interface Pending {
  readonly kind: 'approve' | 'return'
  /** What the page showed when the confirm opened: the decision is about exactly this. */
  readonly shown: Shown
  readonly version: number
  readonly note: string
  readonly rows: readonly ConfirmRow[]
}

export interface ReviewActionsProps {
  readonly detail: ApprovalDetailDto
  /** The release changed under the approver and the change has not been acknowledged. */
  readonly unread: boolean
  /** The last decision made here, held by the page so a later refusal cannot drop it. */
  readonly decided: ApprovalDecisionDto | null
  readonly onDecided: (decision: ApprovalDecisionDto) => void
  /** The page's status line, shown once the request is no longer pending. */
  readonly statusRef: RefObject<HTMLSpanElement | null>
}

export function ReviewActions({
  detail, unread, decided, onDecided, statusRef,
}: ReviewActionsProps) {
  const { approval, release } = detail
  const { exerciseId, timeZone } = useExerciseContext()
  const queryClient = useQueryClient()
  const canWrite = useCanWrite()
  const ids = { note: useId(), reason: useId(), own: useId() }
  const [note, setNote] = useState('')
  // A note was written about one request: it does not carry to the next.
  const [noteFor, setNoteFor] = useState(approval.approvalId)
  if (noteFor !== approval.approvalId) {
    setNoteFor(approval.approvalId)
    setNote('')
  }
  const [pending, setPending] = useState<Pending | null>(null)
  const [sending, setSending] = useState(false)
  // A resubmission is a new request: its decisions start fresh.
  const done = decided?.approvalId === approval.approvalId ? decided : null
  // The request the server said no longer matches what was submitted: it can only be returned.
  const [contentChangedFor, setContentChangedFor] = useState<string | null>(null)
  const approveOffered = !detail.contentChanged && contentChangedFor !== approval.approvalId
  const [problem, setProblem] = useState<string | null>(null)
  const [offerReload, setOfferReload] = useState(false)
  const [announcement, setAnnouncement] = useState('')
  const [trigger, setTrigger] = useState<HTMLElement | null>(null)
  const busy = useRef(false)
  const resultRef = useRef<HTMLDivElement>(null)
  const problemRef = useRef<HTMLParagraphElement>(null)
  const sawPending = useRef(false)

  useEffect(() => {
    if (done !== null && pending === null) resultRef.current?.focus()
  }, [done, pending])

  // A repeat of identical text is skipped by screen readers: alternate a trailing space.
  const announce = (text: string) =>
    setAnnouncement(previous => (previous === text ? `${text}\u00a0` : text))

  useDeskArrivals(announce)

  const trimmed = note.trim()
  const noteReason = trimmed === ''
    ? NOTE_REQUIRED_REASON
    : Array.from(trimmed).length > RETURN_NOTE_MAX ? NOTE_TOO_LONG_REASON : null

  // A confirm about a copy that has since changed, or once writes closed, must not stay open.
  if (pending !== null && !sending
    && (unread || !canWrite || approval.status !== 'pending'
      || (pending.kind === 'approve' && !approveOffered))) {
    setPending(null)
  }

  // Say why the controls went, once, as they go.
  const [wasUnread, setWasUnread] = useState(unread)
  if (wasUnread !== unread) {
    setWasUnread(unread)
    if (unread) announce(CHANGED_SINCE_REVIEW_REASON)
    else {
      // Acknowledged: what was said about the earlier copy is over.
      setProblem(null)
      setOfferReload(false)
    }
  }

  // Someone else decided (or it lapsed) while this page was open: say so.
  const [wasStatus, setWasStatus] = useState(approval.status)
  if (wasStatus !== approval.status) {
    setWasStatus(approval.status)
    if (approval.status !== 'pending' && done === null && !sending) {
      announce(STATUS_TEXT[approval.status])
    }
  }

  // A control that was in use is gone: move focus to what says why.
  useEffect(() => {
    if (approval.status === 'pending') sawPending.current = true
    if (pending !== null || sending || done !== null || unread) return
    if (approval.status !== 'pending') {
      if (!sawPending.current) return
      sawPending.current = false
      statusRef.current?.focus()
    } else if (trigger !== null && !trigger.isConnected) {
      problemRef.current?.focus()
      // Once: a later change must not pull focus back to an old message.
      setTrigger(null)
    }
  }, [approval.status, approveOffered, pending, sending, done, unread, trigger, statusRef])

  const refresh = () => {
    for (const queryKey of [
      approvalInboxKey(exerciseId),
      approvalReviewKey(exerciseId, release.id),
      releaseAuditKey(exerciseId, release.id),
      returnedReleasesKey(exerciseId),
    ]) void queryClient.invalidateQueries({ queryKey })
    // The composer reads a release once: drop a cached copy the decision has outdated.
    queryClient.removeQueries({ queryKey: pressReleaseKey(exerciseId, release.id) })
  }

  const open = (kind: Pending['kind'], opener: HTMLElement) => {
    setProblem(null)
    setOfferReload(false)
    setTrigger(opener)
    const rows: ConfirmRow[] = [
      { label: 'Organization', value: approval.orgName },
      { label: 'Headline', value: release.headline },
    ]
    if (kind === 'approve') {
      rows.push(
        { label: 'Timing', value: approveTimingText(approval.timing, timeZone, scenarioNow().getTime()) },
        {
          label: 'Social post',
          value: approval.crossPost
            ? approval.crossPostText ?? 'As the author asked'
            : 'No social post',
        },
      )
    } else {
      rows.push({ label: 'Your note', value: trimmed })
    }
    setPending({ kind, shown: shownOf(detail), version: release.version, note: trimmed, rows })
  }

  /** The answer was lost: the review says whether the decision landed. */
  const reconcile = async (inFlight: boolean) => {
    const current = await fetchApprovalDetail(release.id).catch(() => null)
    if (current === null) return STILL_UNKNOWN_PROBLEM
    const landed = current.approval.approvalId === approval.approvalId
      && current.approval.status !== 'pending'
    if (landed) {
      const shown = current.approval.status === 'closed'
        ? 'this approval request now shows as closed'
        : `this release now shows as ${current.approval.status}`
      return `The wire did not answer, but ${shown}.`
    }
    return inFlight ? STILL_UNKNOWN_PROBLEM : NOTHING_SENT_PROBLEM
  }

  /** Why the request on the server is no longer the one confirmed, or null when it is. */
  const movedOn = async (action: Pending): Promise<string | null> => {
    let current: ApprovalDetailDto
    try {
      current = await fetchApprovalDetail(release.id)
    } catch (error) {
      const status = (error as { status?: unknown } | null)?.status
      return status === 403 || status === 404
        ? decisionRefusalText(404, null, null)
        : NOTHING_SENT_PROBLEM
    }
    const changedSince = action.kind === 'approve' && current.contentChanged
    if (current.approval.status === 'pending' && !changedSince
      && !differsFromShown(action.shown, current)) {
      return null
    }
    // Show what is there now: it must be read before any decision.
    queryClient.setQueryData(approvalReviewKey(exerciseId, release.id), current)
    void queryClient.invalidateQueries({ queryKey: approvalInboxKey(exerciseId) })
    if (current.approval.status !== 'pending') return NOT_WAITING_PROBLEM
    return differsFromShown(action.shown, current)
      ? MOVED_BEFORE_SEND_PROBLEM
      : `${CHANGED_SINCE_SUBMITTED} Nothing was sent.`
  }

  const confirm = async (action: Pending) => {
    if (busy.current) return
    busy.current = true
    setSending(true)
    try {
      const moved = await movedOn(action)
      if (moved !== null) {
        setProblem(moved)
        announce(moved)
        return
      }
      // Immediately before the verb.
      if (!isPageIdentityCurrent()) {
        setProblem(IDENTITY_PROBLEM)
        announce(IDENTITY_PROBLEM)
        return
      }
      const decision = action.kind === 'approve'
        ? await approveRelease(release.id, action.shown.approvalId, action.version)
        : await returnRelease(release.id, action.shown.approvalId, action.note, action.version)
      queryClient.setQueryData<ApprovalInboxDto>(approvalInboxKey(exerciseId), inbox => inbox && ({
        ...inbox,
        pending: inbox.pending.filter(item => item.releaseId !== release.id),
      }))
      onDecided(decision)
      announce(decisionText(decision, timeZone).join(' '))
      refresh()
    } catch (error) {
      const status = error instanceof ApprovalActionError ? error.status : null
      const unknown = status === null || status === 408 || (status >= 500 && status !== 503)
      const text = unknown
        ? await reconcile(status === null || status === 408 || status === 502 || status === 504)
        : decisionRefusalText(
          status,
          error instanceof ApprovalActionError ? error.retryAfterMs : null,
          error instanceof ApprovalActionError ? error.detail : null,
        )
      const contentChanged = error instanceof ApprovalActionError && isContentChanged(error.detail)
      if (contentChanged) setContentChangedFor(approval.approvalId)
      setOfferReload(contentChanged)
      setProblem(text)
      announce(text)
      refresh()
    } finally {
      busy.current = false
      setSending(false)
      setPending(null)
    }
  }

  const waiting = approval.status === 'pending' && done === null

  return (
    <div className={styles.actions}>
      <div role="status" aria-live="polite" aria-atomic="true" className={styles.srOnly} data-testid="review-live">
        {announcement}
      </div>
      {done === null
        ? null
        : (
          <div ref={resultRef} tabIndex={-1} className={styles.result} data-testid="review-result">
            <FontAwesomeIcon icon={faCircleCheck} aria-hidden="true" />
            <div>{decisionText(done, timeZone).map(line => <p key={line}>{line}</p>)}</div>
          </div>
        )}
      {problem === null
        ? null
        : (
          <p ref={problemRef} tabIndex={-1} className={styles.problem} data-testid="review-problem">
            <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden="true" />
            <span>{problem}</span>
          </p>
        )}
      {offerReload
        ? (
          <button
            type="button"
            className={styles.secondary}
            onClick={() => {
              void queryClient.invalidateQueries({
                queryKey: approvalReviewKey(exerciseId, release.id),
              })
              announce('Release reloaded. Review it again.')
            }}
          >
            Reload the release and its changes
          </button>
        )
        : null}
      {!waiting
        ? null
        : !canWrite
          ? <p className={styles.notice}>{DECISIONS_CLOSED}</p>
          : unread
            ? <p className={styles.notice}>{CHANGED_SINCE_REVIEW_REASON}</p>
            : (
              <>
                {detail.contentChanged
                  ? <p className={styles.notice}>{CHANGED_SINCE_SUBMITTED}</p>
                  : null}
                {approveOffered && approval.canApprove
                  ? (
                    <button
                      type="button"
                      className={styles.primary}
                      onClick={event => open('approve', event.currentTarget)}
                    >
                      {'Approve & release'}
                    </button>
                  )
                  : null}
                {approval.canApprove
                  ? null
                  : <p id={ids.own} className={styles.notice}>{OWN_RELEASE_TEXT}</p>}
                <div className={styles.returnBox}>
                  <label htmlFor={ids.note} className={styles.kicker}>
                    Note to the author (required to return)
                  </label>
                  <textarea
                    id={ids.note}
                    className={styles.textarea}
                    rows={4}
                    required
                    value={note}
                    aria-describedby={noteReason === null ? undefined : ids.reason}
                    onChange={event => setNote(event.target.value)}
                  />
                  {noteReason === null
                    ? null
                    : <p id={ids.reason} className={styles.hint}>{noteReason}</p>}
                  <button
                    type="button"
                    className={styles.secondary}
                    aria-disabled={noteReason !== null}
                    aria-describedby={noteReason === null ? undefined : ids.reason}
                    onClick={event => {
                      if (noteReason === null) open('return', event.currentTarget)
                      else announce(noteReason)
                    }}
                  >
                    Return for revision
                  </button>
                </div>
              </>
            )}
      {pending === null
        ? null
        : (
          <ConfirmReleaseSheet
            title={pending.kind === 'approve' ? 'Approve and release?' : 'Return for revision?'}
            rows={pending.rows}
            notes={pending.kind === 'approve'
              ? ['It goes out under the author\u2019s name, as submitted.']
              : ['The author sees your note, your name and the time.']}
            confirmLabel={pending.kind === 'approve' ? 'Approve & release' : 'Return to author'}
            cancelLabel="Keep reviewing"
            sending={sending}
            returnFocusTo={trigger}
            onConfirm={() => void confirm(pending)}
            onCancel={() => setPending(null)}
          />
        )}
    </div>
  )
}
