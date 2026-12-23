/**
 * features/press/composer/publish/PublishPanel.tsx
 * ---------------------------------------------------------------------------
 * THE PUBLISH PANEL (press-room story 08, #744; PRS-003, PRS-013, D4-002, D4-003, D4-004):
 * fills story 07's `publishPanel` slot with the decision half of the composer.
 *
 *   draft / returned   Release now or Embargo until (scenario time), the cross-post choice,
 *                      one primary action ("Publish to the wire" / "Schedule release" /
 *                      "Submit for approval") -> ONE confirm sheet -> the verb
 *   scheduled          the embargo time and "Cancel embargo" -> one confirm
 *   pending_approval   "Pending approval" and what was requested (story 10)
 *   published          the permalink and the cross-post outcome
 *
 * FLUSH FIRST, FAIL CLOSED. `flush()` runs before the sheet opens AND again before the verb;
 * anything but a saved, editable release of the same version refuses, and nothing is sent. The
 * sheet restates the SAVED copy, and its version goes on the request (the server refuses a
 * stale one). A page whose identity changed in another tab sends nothing.
 *
 * ENDEX (story 11). With `ended`, a confirm that was already open sends nothing: it closes and
 * the composer's ended notice takes focus. A send that raced EndEx says the exercise has ended.
 *
 * AFTER A VERB the answered release is handed back to the composer (`adoptRelease`) and the
 * cache. A 409 whose release moved opens story 07's conflict prompt (`reportConflict`); it is
 * never adopted silently. When the wire does not answer, the release is re-read to learn
 * whether it went out. A publish is never re-sent automatically.
 *
 * TIME (COR-053): entered, shown and compared in scenario time, in the exercise zone.
 *
 * World: participant. CSS Module over skin variables, FontAwesome, no COBRA, no MUI.
 */

import { useEffect, useId, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faChevronDown,
  faChevronUp,
  faCircleCheck,
  faCircleInfo,
  faClock,
  faHourglassHalf,
  faTriangleExclamation,
} from '@fortawesome/free-solid-svg-icons'
import { isPageIdentityCurrent } from '@/core/auth/tokenStore'
import { scenarioNow, useScenarioTime } from '@/core/clock'
import { useExerciseContext } from '@/core/exerciseContext'
import { createScenarioTimeFormatter } from '@/features/channels/primitives/dateline/datelineFormats'
import { EXERCISE_ENDED_WRITE_MESSAGE } from '@/features/participant-shell/writeGate'
import { requestedTimingText } from '../../approval/approvalText'
import { returnedReleasesKey, useReleaseAudit } from '../../approval/useApprovals'
import type { ReleaseAuthorDto } from '../../contract'
import { fetchRelease, pressReleaseKey } from '../../data'
import type { ComposerSlotContext } from '../sheet'
import { ENDED_SHEET_TEXT } from '../sheet/endedText'
import { describeChanges, isEditableState } from '../sheet/draftModel'
import { IDENTITY_CHANGED_NOTE } from '../sheet/identityNote'
import { ConfirmReleaseSheet, type ConfirmRow } from './ConfirmReleaseSheet'
import { CrossPostSection } from './CrossPostSection'
import { useCrossPostPreview } from './useCrossPostPreview'
import {
  ReleaseActionError,
  publishRelease,
  scheduleRelease,
  unscheduleRelease,
  type PairedPostStatus,
  type ReleaseActionResponse,
} from './publishApi'
import {
  CHANGED_PROBLEM,
  CHANGE_NEEDS_APPROVAL_NOTE,
  COOLING_REASON,
  KEPT_FOR_APPROVAL_NOTE,
  NO_SOCIAL_ACCOUNT_WARNING,
  CROSS_POST_MAX,
  NOT_SAVED_PROBLEM,
  NOT_SENT_PROBLEM,
  NO_TIME_REASON,
  PAST_TIME_REASON,
  TOO_LONG_REASON,
  UNCONFIRMED_PROBLEM,
  UNSAVED_REASON,
  UPLOADING_REASON,
  codePoints,
  defaultPostText,
  duringDoubt,
  pairedPostText,
  refusalText,
  type ActionKind,
} from './publishText'
import { instantToLocal, localToInstant, minutesAhead, toOffsetIso } from './zonedScenarioTime'
import styles from './publish.module.css'

const DEFAULT_EMBARGO_MINUTES = 15
const CLOCK_REFRESH_MS = 15_000

/** What the open confirm sheet is about: exactly what will be sent. */
interface Pending {
  readonly kind: ActionKind
  readonly releaseId: string
  readonly version: number
  readonly headline: string
  readonly orgName: string
  readonly embargoIso: string | null
  /** `handle: null` = the server has no account to post from (the post will be skipped). */
  readonly post: { readonly handle: string | null, readonly text: string } | null
  readonly approval: boolean
  readonly heldImages: number
  readonly headlineOnly: boolean
}

/** What a held request asked for, as far as this page knows. */
interface Requested {
  readonly releaseId: string
  readonly embargoIso: string | null
  /** undefined: two requests differed and the server kept the first, which one is not known. */
  readonly post: Pending['post'] | undefined
}

/**
 * `unconfirmed*`: the verb landed, but the wire never said what happened to the post.
 * `not_made`: the request that landed asked for none (the retry that did never ran).
 */
type PostOutcome = PairedPostStatus | 'unconfirmed' | 'unconfirmed_scheduled' | 'not_made' | null

interface Outcome {
  readonly pairedPost: PostOutcome
  readonly handle: string | null
}

/**
 * Whether the server's copy shows that `action` happened. Every write bumps the version exactly
 * once, so anything further on is someone else's later write, and not reported as ours. A hold is
 * not a write (the server's gate returns first; `pending_approval` is derived from a draft), so a
 * held release is still at the version that was sent.
 */
function hasLanded(action: Pending, current: ReleaseAuthorDto) {
  const bumped = current.version === action.version + 1
  const held = action.kind !== 'unschedule' && current.state === 'pending_approval'
    && current.version === action.version
  const target = action.kind === 'unschedule' ? 'draft'
    : action.kind === 'schedule' ? 'scheduled' : 'published'
  return { held, landed: held || (bumped && current.state === target) }
}

/** The post line for a verb found to have landed: asked for, but never confirmed. */
function unheardPost(action: Pending): 'unconfirmed' | 'unconfirmed_scheduled' {
  return action.kind === 'schedule' ? 'unconfirmed_scheduled' : 'unconfirmed'
}

export interface PublishPanelProps {
  readonly context: ComposerSlotContext
  /** The exercise has ended: nothing more is sent from this panel. */
  readonly ended?: boolean
  /** Test seam: the link-card preview debounce. */
  readonly previewDebounceMs?: number
}

export function PublishPanel({ context, ended = false, previewDebounceMs }: PublishPanelProps) {
  const {
    release, org, blockedReason, locked, autosaveState, heldImageCount, fields,
    uploading, isUploading,
    flush, adoptRelease, announce, setEmbargoTime, reportConflict, focusEndedNotice,
  } = context
  const { exerciseId, timeZone } = useExerciseContext()
  const queryClient = useQueryClient()
  const { now } = useScenarioTime(timeZone, CLOCK_REFRESH_MS)
  const ids = {
    timing: useId(), when: useId(), reason: useId(), heading: useId(), options: useId(),
    whenError: useId(),
  }

  const [timing, setTiming] = useState<'now' | 'schedule'>('now')
  const [local, setLocal] = useState('')
  // When the value was entered: which pass of a repeated (DST) hour it means.
  const [enteredAt, setEnteredAt] = useState(0)
  const [crossPost, setCrossPost] = useState(false)
  const [postText, setPostText] = useState<string | null>(null)
  const [pending, setPending] = useState<Pending | null>(null)
  const [sending, setSending] = useState(false)
  const [opening, setOpening] = useState(false)
  // `seen` is what the panel showed when the problem appeared; any change clears it.
  const [failure, setFailure] = useState<
    { readonly text: string, readonly seen: readonly unknown[] | null } | null
  >(null)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  // The last request whose answer never arrived, and whether the warning about it is showing.
  const [lost, setLost] = useState<Pending | null>(null)
  const [doubt, setDoubt] = useState<{ readonly seen: readonly unknown[] | null } | null>(null)
  const [heldVersion, setHeldVersion] = useState<number | null>(null)
  const [requested, setRequested] = useState<Requested | null>(null)
  const [coolingDown, setCoolingDown] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [trigger, setTrigger] = useState<HTMLElement | null>(null)
  const busyRef = useRef(false)
  const cooldownRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const primaryRef = useRef<HTMLButtonElement>(null)
  const focusResult = useRef(false)
  // Read after each await: EndEx may land while a flush or a verb is in flight.
  const endedRef = useRef(ended)
  useEffect(() => {
    endedRef.current = ended
  }, [ended])
  const confirmWasOpen = useRef(false)

  const state = release?.state ?? 'draft'
  const editable = isEditableState(state)
  const scheduling = timing === 'schedule'
  const embargoMs = scheduling ? localToInstant(local, timeZone, enteredAt) : null
  const embargoIso = embargoMs === null ? null : toOffsetIso(embargoMs, timeZone)
  const posting = crossPost && org.pairedHandle !== null
  const preview = useCrossPostPreview(posting && editable, release, previewDebounceMs)
  // The server's answer wins once the card has loaded.
  const handle = preview.card === undefined ? org.pairedHandle : preview.card.handle
  const shownText = postText ?? defaultPostText(fields.headline)
  const approval = org.approvalRequired
  // A return keeps the version, so it must end "submitted" by itself.
  const submitted = heldVersion !== null && release?.version === heldVersion && state !== 'returned'
  const waitingForApproval = submitted || state === 'pending_approval'
  // The record is what the server kept (the FIRST confirm stands), so it wins over this page.
  const trail = useReleaseAudit(waitingForApproval ? (release?.id ?? null) : null)

  // A problem is about what was on screen: the next edit or state change clears it.
  // (Adjusting state during render is React's pattern for this.)
  if (failure !== null) {
    const watched = [fields, autosaveState, release, timing, local, crossPost, postText]
    if (failure.seen === null) setFailure({ text: failure.text, seen: watched })
    else if (failure.seen.some((value, at) => !Object.is(value, watched[at]))) setFailure(null)
  }
  // "May or may not have gone out" is about the wire, so edits, saves and a cancelled confirm
  // keep it: only an answer that settles the lost request clears it (`succeed`, or a 409 that
  // opens the conflict prompt), or the release itself changing state (or locking).
  if (doubt !== null) {
    const watched = [release?.state, locked]
    if (doubt.seen === null) setDoubt({ seen: watched })
    else if (doubt.seen.some((value, at) => !Object.is(value, watched[at]))) setDoubt(null)
  }
  // Out of its embargo by any route (cancelled, or a conflict resolved onto the draft): the
  // picker must not go on holding the old time.
  const [shownState, setShownState] = useState(state)
  if (shownState !== state) {
    setShownState(state)
    // Decided: an approved release that could not go out is a draft at the same version.
    if (shownState === 'pending_approval') setHeldVersion(null)
    if (shownState === 'scheduled' && state === 'draft') {
      setTiming('now')
      setLocal('')
    }
  }
  const problems = [doubt === null ? null : UNCONFIRMED_PROBLEM, failure?.text ?? null]
    .filter(text => text !== null)

  // The release may turn out to have gone later (a conflict loaded it): say what that means
  // for the post that was asked for.
  const found = lost !== null && release !== null && release.id === lost.releaseId
    ? hasLanded(lost, release)
    : null
  const lostPost = found !== null && found.landed && !found.held && lost !== null
    && lost.post !== null
    ? { status: unheardPost(lost), handle: lost.post.handle }
    : null
  const lostLine = lostPost === null ? null : pairedPostText(lostPost.status, lostPost.handle)
  useEffect(() => {
    if (lostLine !== null) announce(lostLine)
  }, [lostLine, announce])

  // The sheet's release line follows the picker (D4-003); a scheduled release shows its own.
  useEffect(() => {
    setEmbargoTime(editable ? embargoIso : null)
  }, [setEmbargoTime, editable, embargoIso])
  useEffect(() => () => setEmbargoTime(null), [setEmbargoTime])

  useEffect(() => () => {
    if (cooldownRef.current !== null) clearTimeout(cooldownRef.current)
  }, [])

  // The button that opened the sheet is gone once the state changes: land on the new state's
  // heading, or, back on a draft, on the primary action.
  useEffect(() => {
    if (!focusResult.current || pending !== null) return
    focusResult.current = false
    const target = headingRef.current ?? primaryRef.current
    target?.focus()
  })

  const describe = (iso: string): string => {
    const t = createScenarioTimeFormatter(iso, timeZone, () => '')
    return `${t.absolute()} ${t.zoneName()}`.trim()
  }

  const fail = (refusal: string, doubted = doubt !== null) => {
    const text = doubted ? duringDoubt(refusal) : refusal
    setFailure({ text, seen: null })
    announce(text)
  }

  const timeReason = !scheduling
    ? null
    : embargoMs === null
      ? NO_TIME_REASON
      : embargoMs <= now.getTime() ? PAST_TIME_REASON : null

  const reason = submitted
    ? 'This release is waiting for approval.'
    : blockedReason
      ?? (uploading ? UPLOADING_REASON : null)
      ?? (locked || ['error', 'rejected', 'conflict', 'reload'].includes(autosaveState)
        ? UNSAVED_REASON
        : null)
      ?? timeReason
      ?? (posting && codePoints(shownText.trim()) > CROSS_POST_MAX ? TOO_LONG_REASON : null)
      ?? (coolingDown ? COOLING_REASON : null)

  /** Saves everything, then answers the saved copy, or null (the reason is already shown). */
  const savedCopy = async (): Promise<{ release: ReleaseAuthorDto, held: number } | null> => {
    if (!isPageIdentityCurrent()) {
      fail(IDENTITY_CHANGED_NOTE)
      return null
    }
    const result = await flush()
    // Nothing is saved after EndEx: that is not a failed save to report.
    if (endedRef.current) return null
    if (!result.ok || result.release === null) {
      fail(NOT_SAVED_PROBLEM)
      return null
    }
    return { release: result.release, held: result.heldImageCount }
  }

  const open = async (kind: ActionKind, opener: HTMLElement) => {
    if (busyRef.current) return
    busyRef.current = true
    setOpening(true)
    try {
      setFailure(null)
      const saved = await savedCopy()
      if (saved === null || endedRef.current) return
      const copy = saved.release
      const right = kind === 'unschedule' ? copy.state === 'scheduled' : isEditableState(copy.state)
      if (!right || copy.orgPersonaId !== org.personaId || copy.headline.trim() === '') {
        fail(CHANGED_PROBLEM)
        return
      }
      // An upload may have started while the save ran.
      if (kind !== 'unschedule' && isUploading()) {
        fail(UPLOADING_REASON)
        return
      }
      setTrigger(opener)
      setPending({
        kind,
        releaseId: copy.id,
        version: copy.version,
        headline: copy.headline,
        orgName: org.name,
        embargoIso: kind === 'schedule' ? embargoIso
          : kind === 'unschedule' ? copy.scheduledScenarioTime : null,
        post: kind !== 'unschedule' && posting
          // An untouched text is the SAVED headline, which the flush may just have moved on.
          ? { handle, text: (postText ?? '').trim() || defaultPostText(copy.headline) }
          : null,
        approval,
        heldImages: saved.held,
        headlineOnly: copy.bodyHtml === '' && copy.payload.document === null,
      })
    } finally {
      busyRef.current = false
      setOpening(false)
    }
  }

  const call = (action: Pending): Promise<ReleaseActionResponse> => {
    const { releaseId, version } = action
    const crossPostBody = action.post === null ? null : { text: action.post.text }
    if (action.kind === 'unschedule') {
      return unscheduleRelease(releaseId, { confirmed: true, version })
    }
    if (action.kind === 'schedule') {
      return scheduleRelease(releaseId, {
        confirmed: true, version, scenarioTime: action.embargoIso ?? '', crossPost: crossPostBody,
      })
    }
    return publishRelease(releaseId, { confirmed: true, version, crossPost: crossPostBody })
  }

  const adopt = (next: ReleaseAuthorDto) => {
    queryClient.setQueryData(pressReleaseKey(exerciseId, next.id), next)
    adoptRelease(next)
  }

  const succeed = (
    action: Pending,
    next: ReleaseAuthorDto,
    extra: { held: boolean, pairedPost: PostOutcome },
  ) => {
    focusResult.current = true
    // It went out: the new state's heading takes focus, not the ended notice.
    confirmWasOpen.current = false
    setLost(null)
    setDoubt(null)
    setFailure(null)
    adopt(next)
    setOutcome({
      pairedPost: extra.pairedPost,
      handle: action.post?.handle ?? null,
    })
    const post = pairedPostText(extra.pairedPost ?? 'none', action.post?.handle ?? null)
    if (action.kind === 'unschedule') {
      announce('Embargo cancelled. This release is a draft again.')
    } else if (extra.held) {
      setHeldVersion(next.version)
      // A resubmission ends the author's "returned" row.
      void queryClient.invalidateQueries({ queryKey: returnedReleasesKey(exerciseId) })
      const differs = lost !== null && lost.releaseId === action.releaseId
        && (lost.post?.text !== action.post?.text || lost.embargoIso !== action.embargoIso)
      setRequested({
        releaseId: next.id,
        embargoIso: action.embargoIso,
        post: differs ? undefined : action.post,
      })
      // The sheet is not embargoed until an approver says so.
      setTiming('now')
      announce('Submitted for approval. Pending approval. It is not public yet.')
    } else if (action.kind === 'schedule') {
      const unsure = extra.pairedPost === 'unconfirmed_scheduled' || extra.pairedPost === 'not_made'
        ? ` ${post ?? ''}`
        : ''
      const due = next.scheduledScenarioTime ?? action.embargoIso ?? ''
      announce(`Scheduled. Embargoed until ${describe(due)}.${unsure}`)
    } else {
      announce(`Released to the wire. ${post ?? ''}`.trim())
    }
  }

  /**
   * The verb landed, but the answer that said so never arrived. `notMade`: the retry asked for a
   * post, and the request that actually landed did not.
   */
  const succeedUnheard = (
    action: Pending,
    current: ReleaseAuthorDto,
    held: boolean,
    notMade = false,
  ) => {
    // Never adopt a copy that is not what is on the sheet: on an editable one the next keystroke
    // would save this text over theirs, and a locked one would pass theirs off as released.
    if (describeChanges(fields, current, org).length > 0) {
      setLost(action)
      setDoubt(null)
      reportConflict(current)
      return
    }
    const post = held
      ? null
      : notMade ? 'not_made' : action.post !== null ? unheardPost(action) : null
    succeed(action, current, { held, pairedPost: post })
  }

  /** The lost request, if `action` is a retry of it. */
  const lostBefore = (action: Pending): Pending | null => (
    lost !== null && lost.kind === action.kind && lost.releaseId === action.releaseId
      // Invariant: a retry is built from the release as it is now, never older than what was lost.
      && lost.version <= action.version
      ? lost
      : null
  )

  const unconfirmed = (action: Pending) => {
    setLost(action)
    setDoubt({ seen: null })
    setFailure(null)
    announce(UNCONFIRMED_PROBLEM)
  }

  /**
   * The answer was lost: read the release to learn whether the verb landed. `inFlight`: the
   * request may still be running (no answer, a timeout, a gateway), so an unchanged release
   * does not prove nothing was sent.
   */
  const reconcile = async (sent: Pending, inFlight: boolean) => {
    // On a retry, either request may be what landed: a post either one asked for is reported.
    const earlier = lostBefore(sent)
    const action = earlier === null ? sent : { ...sent, post: earlier.post ?? sent.post }
    const current = await fetchRelease(action.releaseId).catch(() => null)
    if (current === null) {
      unconfirmed(action)
      return
    }
    const { held, landed } = hasLanded(action, current)
    if (landed) succeedUnheard(action, current, held)
    else if (inFlight) unconfirmed(action)
    else fail(NOT_SENT_PROBLEM)
  }

  const refused = async (action: Pending, error: unknown) => {
    const status = error instanceof ReleaseActionError ? error.status : null
    if (!(error instanceof ReleaseActionError) || status === null || status === 408
      || (status >= 500 && status !== 503)) {
      await reconcile(action, status === null || status === 408 || status === 502 || status === 504)
      return
    }
    let settled = false
    if (status === 409 && error.current !== null) {
      // A 409 means THIS request never ran. If it repeats a lost one that had landed, that is
      // what the server's copy shows (a held release has not even moved a version).
      const earlier = lostBefore(action)
      if (earlier !== null) {
        const { held, landed } = hasLanded(earlier, error.current)
        if (landed) {
          const notMade = earlier.post === null && action.post !== null
          succeedUnheard(earlier, error.current, held, notMade)
          return
        }
      }
      // Already waiting (a hold keeps the version): show the release as waiting.
      if (error.current.state === 'pending_approval' && error.current.version === action.version
        && describeChanges(fields, error.current, org).length === 0) {
        adopt(error.current)
      }
      if (error.current.version !== action.version) {
        // The server's copy settles what became of the lost request.
        setDoubt(null)
        settled = true
        reportConflict(error.current)
      }
    }
    if (status === 429) {
      setCoolingDown(true)
      if (cooldownRef.current !== null) clearTimeout(cooldownRef.current)
      cooldownRef.current = setTimeout(() => setCoolingDown(false), error.retryAfterMs ?? 5000)
    }
    const text = status === 403 && endedRef.current
      ? EXERCISE_ENDED_WRITE_MESSAGE
      : refusalText(status, error.retryAfterMs, error.detail)
    fail(text, !settled && doubt !== null)
  }

  /** True, and said aloud, once the exercise has ended: nothing is sent. */
  const stoppedByEnd = () => {
    if (!endedRef.current) return false
    announce(ENDED_SHEET_TEXT)
    return true
  }

  const confirm = async (action: Pending) => {
    if (busyRef.current) return
    busyRef.current = true
    setSending(true)
    try {
      if (stoppedByEnd()) return
      const saved = await savedCopy()
      if (stoppedByEnd() || saved === null) return
      if (saved.release.id !== action.releaseId || saved.release.version !== action.version) {
        fail(CHANGED_PROBLEM)
        return
      }
      // Immediately before the verb: a file still uploading is not on the release.
      if (action.kind !== 'unschedule' && isUploading()) {
        fail(`${UPLOADING_REASON} Nothing was sent.`)
        return
      }
      if (action.kind === 'schedule'
        && Date.parse(action.embargoIso ?? '') <= scenarioNow().getTime()) {
        fail(`${PAST_TIME_REASON} Nothing was sent.`)
        return
      }
      try {
        const answer = await call(action)
        succeed(action, answer.release, {
          held: answer.held,
          pairedPost: answer.pairedPost?.status ?? null,
        })
      } catch (error) {
        await refused(action, error)
      }
    } finally {
      busyRef.current = false
      setSending(false)
      setPending(null)
    }
  }

  // After EndEx the dialog's opener is disabled: focus goes to the notice instead. Declared
  // after the result-focus effect, and after the dialog's own focus return, so it wins.
  useEffect(() => {
    if (pending !== null) {
      confirmWasOpen.current = true
      return
    }
    if (!confirmWasOpen.current) return
    confirmWasOpen.current = false
    if (ended) focusEndedNotice()
  }, [pending, ended, focusEndedNotice])

  const blocked = reason !== null || opening

  // The phone's closed disclosure still says what was decided.
  const summary = `${scheduling ? 'Embargo' : 'Release now'} \u00b7 ${
    posting
      ? handle === null ? 'Social post will be skipped' : `Also post from ${handle}`
      : 'No social post'
  }`

  const primaryLabel = opening
    ? 'Saving\u2026'
    : approval
      ? 'Submit for approval'
      : scheduling ? 'Schedule release' : 'Publish to the wire'

  const heading = (icon: typeof faClock | null, text: string) => (
    <h2 id={ids.heading} ref={headingRef} tabIndex={-1} className={styles.heading}>
      {icon === null ? null : <FontAwesomeIcon icon={icon} aria-hidden="true" />}
      {text}
    </h2>
  )

  const postOutcome = lostLine
    ?? (outcome?.pairedPost ? pairedPostText(outcome.pairedPost, outcome.handle) : null)

  /** The timing and social post being waited on: the record's after a reload. */
  const requestedNow = (): { line: string, postText: string | null } | null => {
    const latest = trail.data?.[trail.data.length - 1]
    const recorded = latest?.kind === 'approval_requested' ? latest.timing : null
    const here = requested !== null && requested.releaseId === release?.id ? requested : null
    const timing = recorded ?? (here === null ? null : {
      action: here.embargoIso === null ? 'publish' as const : 'schedule' as const,
      scheduledScenarioTime: here.embargoIso,
    })
    if (timing === null) return null
    // undefined: not known here (two requests differed, and the record has not answered).
    const asked = recorded === null
      ? here?.post
      : recorded.crossPost
        ? { handle: here?.post?.handle ?? org.pairedHandle, text: recorded.crossPostText }
        : null
    const post = asked === undefined
      ? ''
      : asked === null
        ? '; no social post'
        : asked.handle === null
          ? '; the social post will be skipped'
          : `; social post from ${asked.handle}`
    return {
      line: `Requested: ${requestedTimingText(timing, timeZone)}${post}.`,
      postText: asked?.handle ? asked.text : null,
    }
  }

  let content
  if (waitingForApproval) {
    const asked = requestedNow()
    content = (
      <>
        {heading(faHourglassHalf, 'Pending approval')}
        <p className={styles.hint}>It is not public yet. An approver has to release it.</p>
        {asked === null
          ? null
          : <p className={styles.hint} data-testid="requested-line">{asked.line}</p>}
        {asked === null || asked.postText === null
          ? null
          : (
            <p className={styles.hint} data-testid="requested-post">
              {`Social post text: ${asked.postText}`}
            </p>
          )}
        <p className={styles.hint}>{CHANGE_NEEDS_APPROVAL_NOTE}</p>
      </>
    )
  } else if (state === 'published') {
    content = (
      <>
        {heading(faCircleCheck, 'Released to the wire')}
        {release?.permalink
          ? <p><Link className={styles.link} to={release.permalink}>View the release</Link></p>
          : null}
        {postOutcome === null ? null : <p className={styles.hint} data-testid="post-outcome">{postOutcome}</p>}
      </>
    )
  } else if (state === 'scheduled') {
    content = (
      <>
        {heading(faClock, 'Embargoed')}
        {release?.scheduledScenarioTime
          ? <p className={styles.hint}>{`Releases ${describe(release.scheduledScenarioTime)}.`}</p>
          : null}
        {postOutcome === null ? null : <p className={styles.hint} data-testid="post-outcome">{postOutcome}</p>}
        <button
          type="button"
          className={styles.secondary}
          aria-disabled={coolingDown || opening}
          aria-busy={opening}
          onClick={event => {
            if (!coolingDown && !opening) void open('unschedule', event.currentTarget)
          }}
        >
          Cancel embargo
        </button>
      </>
    )
  } else if (state === 'retracted') {
    content = heading(faCircleInfo, 'This release was retracted')
  } else {
    content = (
      <>
        <button
          type="button"
          className={styles.toggle}
          aria-expanded={expanded}
          aria-controls={ids.options}
          onClick={() => setExpanded(value => !value)}
        >
          <FontAwesomeIcon icon={expanded ? faChevronDown : faChevronUp} aria-hidden="true" />
          <span>{`Options: ${summary}`}</span>
        </button>
        <div id={ids.options} className={styles.options} data-open={expanded}>
          <fieldset className={styles.group}>
            <legend className={styles.kicker}>Timing</legend>
            <label className={styles.choice}>
              <input
                type="radio"
                name={ids.timing}
                checked={!scheduling}
                onChange={() => setTiming('now')}
              />
              <span>Release now</span>
            </label>
            <label className={styles.choice}>
              <input
                type="radio"
                name={ids.timing}
                checked={scheduling}
                onChange={() => {
                  setTiming('schedule')
                  const at = minutesAhead(scenarioNow().getTime(), DEFAULT_EMBARGO_MINUTES)
                  if (local === '') {
                    setEnteredAt(scenarioNow().getTime())
                    setLocal(instantToLocal(at, timeZone))
                  }
                }}
              />
              <span>Embargo until&hellip;</span>
            </label>
            {scheduling
              ? (
                <div className={styles.picker}>
                  <label htmlFor={ids.when} className={styles.hint}>
                    {`Embargo lifts (scenario time, ${createScenarioTimeFormatter(
                      embargoIso ?? now.toISOString(), timeZone, () => '',
                    ).zoneName()})`}
                  </label>
                  <input
                    id={ids.when}
                    type="datetime-local"
                    className={styles.when}
                    value={local}
                    min={instantToLocal(now.getTime(), timeZone)}
                    aria-invalid={timeReason !== null}
                    aria-describedby={timeReason === null
                      ? undefined
                      : reason === timeReason ? ids.reason : ids.whenError}
                    onChange={event => {
                      setEnteredAt(scenarioNow().getTime())
                      setLocal(event.target.value)
                    }}
                  />
                  {timeReason !== null && reason !== timeReason
                    ? <p id={ids.whenError} className={styles.hint}>{timeReason}</p>
                    : null}
                </div>
              )
              : null}
          </fieldset>
          <CrossPostSection
            pairedHandle={org.pairedHandle}
            checked={crossPost}
            onCheckedChange={setCrossPost}
            text={shownText}
            onTextChange={setPostText}
            saved={release !== null}
            preview={preview}
          />
          {approval
            ? (
              <p className={styles.hint}>
                <FontAwesomeIcon icon={faCircleInfo} aria-hidden="true" />{' '}
                This organization&apos;s releases need approval before they go public.
                {` ${KEPT_FOR_APPROVAL_NOTE}`}
              </p>
            )
            : null}
        </div>
        {heldImageCount > 0
          ? (
            <p className={styles.warning}>
              <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden="true" />
              <span>{heldImageWarning(heldImageCount)}</span>
            </p>
          )
          : null}
        {reason === null ? null : <p id={ids.reason} className={styles.hint}>{reason}</p>}
        <button
          ref={primaryRef}
          type="button"
          className={styles.primary}
          aria-disabled={blocked}
          aria-busy={opening}
          aria-describedby={reason === null ? undefined : ids.reason}
          onClick={event => {
            if (!blocked) void open(scheduling ? 'schedule' : 'publish', event.currentTarget)
          }}
        >
          {primaryLabel}
        </button>
      </>
    )
  }

  return (
    <div className={styles.panel} data-testid="publish-panel">
      {content}
      {problems.length === 0
        ? null
        : (
          <div data-testid="publish-problem">
            {problems.map(text => (
              <p key={text} className={styles.problem}>
                <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden="true" />
                <span>{text}</span>
              </p>
            ))}
          </div>
        )}
      {pending === null
        ? null
        : (
          <ConfirmReleaseSheet
            {...confirmContent(pending, describe)}
            sending={sending}
            returnFocusTo={trigger}
            onConfirm={() => void confirm(pending)}
            onCancel={() => setPending(null)}
          />
        )}
    </div>
  )
}

function heldImageWarning(count: number): string {
  return count === 1
    ? '1 image has no description, so it is not saved and will not be released.'
    : `${count} images have no description, so they are not saved and will not be released.`
}

function postRow(post: Pending['post']): string {
  if (post === null) return 'No social post'
  return `${post.handle ?? 'Will be skipped'}: \u201c${post.text}\u201d`
}

/** The words of the one confirm sheet. */
function confirmContent(pending: Pending, describe: (iso: string) => string) {
  const when = pending.embargoIso === null ? null : describe(pending.embargoIso)
  const rows: ConfirmRow[] = [
    { label: 'Organization', value: pending.orgName },
    { label: 'Headline', value: pending.headline },
  ]
  if (pending.kind === 'unschedule') {
    return {
      title: 'Cancel this embargo?',
      rows: when === null ? rows : [...rows, { label: 'Was due', value: when }],
      notes: [
        'The release returns to draft and will not go out.',
        ...(pending.approval ? ['Approvers will be notified.'] : []),
        'A record of the cancellation is kept on the wire.',
      ],
      confirmLabel: 'Cancel embargo',
      cancelLabel: 'Keep it scheduled',
    }
  }
  // A hold keeps both and approval applies them (story 06), so both are restated.
  rows.push(
    {
      label: 'Timing',
      value: when === null
        ? pending.approval ? 'As soon as it is approved' : 'Now'
        : `Embargoed until ${when}`,
    },
    { label: 'Social post', value: postRow(pending.post) },
  )
  const skipped = pending.post !== null && pending.post.handle === null
  const warnings = [
    ...(skipped ? [NO_SOCIAL_ACCOUNT_WARNING] : []),
    ...(pending.heldImages > 0 ? [heldImageWarning(pending.heldImages)] : []),
    ...(pending.headlineOnly ? ['No body or attachment: it goes out as a headline only.'] : []),
  ]
  return {
    title: pending.approval
      ? 'Submit for approval?'
      : pending.kind === 'schedule' ? 'Schedule this release?' : 'Publish this release?',
    rows,
    notes: pending.approval
      ? [
        'This is not public yet. An approver has to release it.',
        KEPT_FOR_APPROVAL_NOTE,
        CHANGE_NEEDS_APPROVAL_NOTE,
      ]
      : [],
    warnings,
    confirmLabel: pending.approval
      ? 'Submit for approval'
      : pending.kind === 'schedule' ? 'Schedule release' : 'Publish now',
    cancelLabel: 'Keep editing',
  }
}
