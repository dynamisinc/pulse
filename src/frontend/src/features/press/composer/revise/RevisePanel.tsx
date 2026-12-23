/**
 * features/press/composer/revise/RevisePanel.tsx
 * ---------------------------------------------------------------------------
 * Below the sheet in revise mode (press-room story 11; PRS-005, D4-002): the optional public
 * note, ONE confirmation that says an "Updated {scenario time}" marker will appear, and the
 * single `revise` call. There is no other lever here: no correction, no quiet rewrite, no
 * retract (Q6).
 *
 * CONFLICT. A 409 (a colleague updated first) sends nothing further: the prompt shows what
 * THEY changed (story 10's `DraftDiff`), the author's text stays on the sheet, and only
 * "Load their version" replaces it, after which the unsent changes stay listed below.
 *
 * DOUBT. A failure that is not a plain refusal may have committed (a 500 after the save, a
 * dropped connection), so the release is re-read: if it moved on and matches the sheet the
 * update landed; otherwise the author is told to check the page. Nothing is re-sent by itself.
 *
 * World: participant. CSS Module over skin variables, FontAwesome, no COBRA, no MUI.
 */

import { useEffect, useId, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faPenToSquare, faTriangleExclamation } from '@fortawesome/free-solid-svg-icons'
import { isPageIdentityCurrent } from '@/core/auth/tokenStore'
import { useScenarioTime } from '@/core/clock'
import { useExerciseContext } from '@/core/exerciseContext'
import {
  EXERCISE_ENDED_WRITE_MESSAGE,
  isEndedRefusal,
  useExerciseEndedFlag,
} from '@/features/participant-shell/writeGate'
import { createScenarioTimeFormatter } from '@/features/channels/primitives/dateline/datelineFormats'
import { DraftDiff } from '../../approval/DraftDiff'
import { changesSinceReview } from '../../approval/reviewedChanges'
import type { ReleaseAuthorDto } from '../../contract'
import { fetchRelease, PressApiError } from '../../data'
import { ConfirmReleaseSheet } from '../publish/ConfirmReleaseSheet'
import { ReleaseActionError } from '../publish/publishApi'
import type { ComposerSlotContext } from '../sheet/ReleaseComposer'
import {
  CHANGED_FIELD_LABEL,
  attachedAltOf,
  blockedReason,
  describeChanges,
  fieldsFromRelease,
  toWriteRequest,
} from '../sheet/draftModel'
import { ENDED_SHEET_TEXT } from '../sheet/endedText'
import { IDENTITY_CHANGED_NOTE } from '../sheet/identityNote'
import { comparableRelease, comparableSheet } from './comparable'
import { REVISION_NOTE_MAX, reviseRelease } from './reviseApi'
import {
  HELD_IMAGE_REASON,
  HELD_TEXT,
  IN_DOUBT_TEXT,
  NOTHING_CHANGED_REASON,
  RESOLVE_CONFLICT_REASON,
  UPDATE_LABEL,
  UPLOADING_REASON,
  markerNote,
  refusalText,
} from './reviseText'
import styles from './revise.module.css'

/** What the author had typed before loading a colleague's version (never discarded). */
export interface UnsentChanges {
  readonly theirs: ReleaseAuthorDto
  readonly mine: ReturnType<typeof comparableSheet>
}

export interface RevisePanelProps {
  readonly context: ComposerSlotContext
  readonly note: string
  readonly onNote: (note: string) => void
  readonly unsent: UnsentChanges | null
  /** The public page of the release. */
  readonly backTo: string
  readonly onRevised: (release: ReleaseAuthorDto) => void
  /** Start again from the server's copy (the author chose "Load their version"). */
  readonly onLoadTheirs: (unsent: UnsentChanges) => void
}

/** Statuses that say plainly that nothing was written. */
const REFUSED = new Set([400, 401, 403, 404, 408, 413, 422, 423, 429, 503])

export function RevisePanel(props: RevisePanelProps) {
  const { context, note, onNote, unsent, backTo, onRevised, onLoadTheirs } = props
  const { release, fields, org } = context
  const { timeZone } = useExerciseContext()
  const { now } = useScenarioTime(timeZone)
  // The control that opened the confirmation, while it is open.
  const [opener, setOpener] = useState<HTMLElement | null>(null)
  const ended = useExerciseEndedFlag()
  // Read after the request: EndEx may land while it is in flight.
  const endedRef = useRef(ended)
  useEffect(() => {
    endedRef.current = ended
  }, [ended])
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [theirs, setTheirs] = useState<ReleaseAuthorDto | null>(null)
  const inFlight = useRef(false)
  const conflictRef = useRef<HTMLHeadingElement>(null)
  const noteId = useId()
  const reasonId = useId()

  const titleRef = useRef<HTMLHeadingElement>(null)
  const announce = context.announce
  const loadedTheirs = unsent !== null

  // Arriving on a colleague's copy: say so, and keep the keyboard user at this panel.
  useEffect(() => {
    if (!loadedTheirs) return
    announce('Their version is on the sheet. Your unsent changes are listed below.')
    titleRef.current?.focus()
  }, [loadedTheirs, announce])

  const changed = release === null ? [] : describeChanges(fields, release, org)
  const dirty = changed.length > 0 || note.trim() !== ''

  // Closing or reloading the tab with unsent changes warns.
  useEffect(() => {
    if (!dirty) return
    const warn = (event: BeforeUnloadEvent) => {
      if (!isPageIdentityCurrent()) return
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  // The prompt takes focus, so a keyboard user lands on it when the dialog closes.
  useEffect(() => {
    if (theirs !== null) conflictRef.current?.focus()
  }, [theirs])

  if (release === null) return null

  const reason = ended
    ? ENDED_SHEET_TEXT
    : theirs !== null
      ? RESOLVE_CONFLICT_REASON
      : context.blockedReason
      ?? (context.uploading
        ? UPLOADING_REASON
        : context.heldImageCount > 0
          ? HELD_IMAGE_REASON
          : changed.length === 0 ? NOTHING_CHANGED_REASON : null)

  const fail = (text: string) => {
    setProblem(text)
    context.announce(text)
  }

  const conflict = (current: ReleaseAuthorDto) => {
    setTheirs(current)
    setProblem(null)
    context.announce(current.state === 'published'
      ? 'This release was updated by someone else. Nothing has been overwritten.'
      : 'This release can no longer be updated.')
  }

  const send = async () => {
    if (inFlight.current) return
    if (context.isUploading() || blockedReason(fields) !== null) return
    // Ended while the dialog was open: nothing is sent.
    if (endedRef.current) {
      setOpener(null)
      context.announce(ENDED_SHEET_TEXT)
      return
    }
    if (!isPageIdentityCurrent()) {
      setOpener(null)
      fail(IDENTITY_CHANGED_NOTE)
      return
    }
    inFlight.current = true
    setSending(true)
    setProblem(null)
    try {
      const result = await reviseRelease(release.id, {
        note: note.trim() === '' ? null : note.trim(),
        fields: toWriteRequest(fields, org, release.version, attachedAltOf(release)),
      })
      onRevised(result.release)
    } catch (error) {
      const status = error instanceof PressApiError ? error.status : null
      const cause = error instanceof ReleaseActionError ? error.cause : error
      if (isEndedRefusal(cause, endedRef.current)) {
        fail(EXERCISE_ENDED_WRITE_MESSAGE)
      } else if (status === 409) {
        const current = (error instanceof ReleaseActionError ? error.current : null)
          ?? await fetchRelease(release.id).catch(() => null)
        if (current === null) fail(refusalText(null))
        // Same version, still published: the funnel held the write; nobody else edited.
        else if (current.state === 'published' && current.version === release.version) {
          fail(HELD_TEXT)
        } else conflict(current)
      } else if (status !== null && REFUSED.has(status)) {
        fail(refusalText(status))
      } else {
        const current = await fetchRelease(release.id).catch(() => null)
        if (current !== null && current.version > release.version
          && describeChanges(fields, current, org).length === 0) {
          onRevised(current)
          return
        }
        fail(IN_DOUBT_TEXT)
      }
      setOpener(null)
    } finally {
      inFlight.current = false
      setSending(false)
    }
  }

  const openConfirm = (from: HTMLElement) => {
    if (reason !== null) {
      context.announce(reason)
      return
    }
    setProblem(null)
    setOpener(from)
  }

  const theirChanges = theirs === null
    ? []
    : describeChanges(fieldsFromRelease(release, org), theirs, org)

  return (
    <section className={styles.panel} aria-labelledby={`${noteId}-title`} data-testid="revise-panel">
      <h2 ref={titleRef} tabIndex={-1} id={`${noteId}-title`} className={styles.title}>{UPDATE_LABEL}</h2>
      <p className={styles.hint}>Readers see your changes only after you confirm.</p>

      {theirs === null
        ? null
        : (
          <div data-testid="revise-conflict">
            <h3 ref={conflictRef} tabIndex={-1} className={styles.title}>
              <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden="true" />{' '}
              {theirs.state === 'published'
                ? 'Someone else updated this release'
                : 'This release can no longer be updated'}
            </h3>
            <p className={styles.hint}>
              Nothing has been overwritten. Your text is still on the sheet.
            </p>
            {theirs.state !== 'published'
              ? null
              : (
                <>
                  <DraftDiff
                    title="Their changes"
                    caption="Compared with the version you started from."
                    diff={changesSinceReview(
                      comparableRelease(release, org),
                      comparableRelease(theirs, org),
                      theirs.updatedScenarioTime ?? now.toISOString(),
                    )}
                  />
                  {theirChanges.includes('images')
                    ? <p className={styles.hint}>The images differ too.</p>
                    : null}
                  <button
                    type="button"
                    className={styles.secondary}
                    onClick={() => {
                      onLoadTheirs({ theirs, mine: comparableSheet(release, fields, org) })
                    }}
                  >
                    Load their version
                  </button>
                </>
              )}
          </div>
        )}

      {unsent === null
        ? null
        : (
          <div data-testid="revise-unsent">
            <DraftDiff
              title="Your changes that were not sent"
              caption="Compared with the version now on the sheet. Copy anything you still need."
              diff={changesSinceReview(
                comparableRelease(unsent.theirs, org),
                unsent.mine,
                unsent.theirs.updatedScenarioTime ?? now.toISOString(),
              )}
            />
          </div>
        )}

      <label className={styles.label} htmlFor={noteId}>Note to readers (optional)</label>
      <textarea
        id={noteId}
        className={styles.note}
        maxLength={REVISION_NOTE_MAX}
        placeholder="Corrected the shelter address"
        value={note}
        readOnly={ended}
        onChange={event => onNote(event.target.value)}
      />

      {problem === null
        ? null
        : (
          <p className={styles.problem} data-testid="revise-problem">
            <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden="true" />
            <span>{problem}</span>
          </p>
        )}
      {reason === null ? null : <p id={reasonId} className={styles.hint}>{reason}</p>}

      <div className={styles.actions}>
        <button
          type="button"
          className={styles.primary}
          aria-disabled={reason !== null}
          aria-describedby={reason === null ? undefined : reasonId}
          onClick={event => openConfirm(event.currentTarget)}
        >
          <FontAwesomeIcon icon={faPenToSquare} aria-hidden="true" />
          <span>Update release</span>
        </button>
        <Link className={styles.secondary} to={backTo}>Cancel</Link>
      </div>

      {opener === null
        ? null
        : (
          <ConfirmReleaseSheet
            title="Update this release?"
            rows={[
              { label: 'Headline', value: fields.headline },
              { label: 'You changed', value: changed.map(c => CHANGED_FIELD_LABEL[c]).join(', ') },
              { label: 'Note to readers', value: note.trim() === '' ? 'None' : note.trim() },
            ]}
            notes={[markerNote(
              createScenarioTimeFormatter(now.toISOString(), timeZone, () => '').time(),
            )]}
            confirmLabel="Post update"
            cancelLabel="Keep editing"
            sending={sending}
            returnFocusTo={opener}
            onConfirm={() => void send()}
            onCancel={() => setOpener(null)}
          />
        )}
    </section>
  )
}
