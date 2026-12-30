/**
 * features/press/composer/sheet/ReleaseComposer.tsx
 * ---------------------------------------------------------------------------
 * `<ReleaseComposer>`: THE COMPOSER (press-room story 07, #743; D4-001, D4-005, D4-006,
 * PRS-001, PRS-002, PRS-004, NFR-007). It mounts the `wire-room` skin, owns the draft's
 * fields and its ambient autosave, and renders the letterhead sheet. Stories 08, 10 and 11
 * plug into declared SLOTS; this story renders nothing in them:
 *
 *   publishPanel    release timing, cross-post, the confirmation sheet (story 08). On a
 *                   phone it is the sticky bottom bar, from 960px the right-hand column.
 *   returnedBanner  the approver's return note (story 10), above the sheet, shown only for
 *                   a `returned` release (and, with `returnedBannerOnDraft`, the draft it
 *                   becomes on the first saved edit, until it is resubmitted).
 *   wireRecord      the release's approval trail (story 10), below the sheet.
 *
 * A draft whose scheduled publish was refused (`release.scheduleRefused`) shows the
 * `ScheduleRefusedNotice` above the sheet: static text, not a live region.
 *
 * A slot is a node or a function of `ComposerSlotContext`: the release as last saved, the
 * sheet's fields, the org, the publish blockers (`blockedReason`: null when the headline is
 * present; `headlineOnlyNote`), and `flush()` / `adoptRelease()` so a publish can save first
 * and hand the answered DTO back (the version moved). `flush()` resolves `{ ok, release }`.
 *
 * AUTOSAVE (D4-006, PRS-004). No Save button: edits are debounced and also saved when focus
 * leaves a field. The header shows "Saving..." / "Saved at {scenario time}" / "Not saved \u2014
 * retry" (text, not colour). A failure keeps the text on the sheet; a 409 opens a
 * non-destructive prompt that says WHAT changed and offers "Load their version" or "Keep mine"
 * (nothing is discarded until the author chooses).
 *
 * LIVE REGIONS. Two polite regions, neither of them the status line, so a screen reader hears
 * each change once and not on every keystroke: the SAVE region (the first save, each recovery,
 * failures, conflicts) and the ACTIVITY region (uploads, attaches, removals and their refusals).
 * They are separate so a save never overwrites an upload announcement that is still being read.
 *
 * DISCLOSURE (NFR-007). The standing capture string sits in the header's help text (not a
 * modal). Story 12 serves it later; until then `CAPTURE_DISCLOSURE_DEFAULT` is used.
 *
 * LOCKED. A release that is scheduled, pending approval, published or retracted is not edited
 * here: the sheet is read-only, nothing is saved.
 *
 * REVISE MODE (story 11, `mode="revise"`, a PUBLISHED release). The sheet is editable except
 * the dateline, and nothing is autosaved (the autosave engine never writes a published release);
 * the caller's `wireRecord` slot holds the one confirmed write. Leaving with changes prompts.
 *
 * EXERCISE ENDED WHILE OPEN (story 11). The sheet keeps its text, read-only (still selectable),
 * a polite notice says it cannot be sent, the options panel is disabled and autosave writes
 * nothing. Opening a sheet after EndEx is refused by the containers, not here.
 *
 * World: participant. Skin scope + CSS Module, no COBRA, no MUI components.
 */

import {
  useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode,
} from 'react'
import { UNSAFE_DataRouterContext } from 'react-router-dom'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCircleInfo, faTriangleExclamation } from '@fortawesome/free-solid-svg-icons'
import { OutletSkinScope } from '@/features/channels/skin'
import { useExerciseEndedFlag } from '@/features/participant-shell/writeGate'
import type { ReleaseAuthorDto, ReleaseOrgDto } from '../../contract'
import { AutosaveStatus } from './AutosaveStatus'
import { autosaveText, useSavedTime } from './autosaveText'
import { ReleasingAsChip } from './ReleasingAsChip'
import { ReleaseSheet } from './ReleaseSheet'
import { ScheduledChip } from './ScheduledChip'
import { ScheduleRefusedNotice } from './ScheduleRefusedNotice'
import { UnsavedGuard } from './UnsavedGuard'
import { ENDED_SHEET_TEXT } from './endedText'
import {
  CHANGED_FIELD_LABEL,
  blankFields,
  blockedReason,
  bodyPreview,
  describeChanges,
  fieldsFromRelease,
  headlineOnlyNote,
  heldImageCount,
  isEditableState,
  type DraftFields,
} from './draftModel'
import { useDeskArrivals } from '../../approval/deskAnnounce'
import { useUploadGate } from './useUploadGate'
import { useReleaseAutosave, type AutosaveState, type FlushResult } from './useReleaseAutosave'
import styles from './sheet.module.css'

/** The standing NFR-007 capture disclosure (story 12 will serve the live string). */
export const CAPTURE_DISCLOSURE_DEFAULT =
  'Your drafting activity, including drafts and edit timing, is recorded for the exercise evaluation'

/** The wire-room outlet reference the sheet mounts its skin from (the default press outlet). */
const WIRE_ROOM_OUTLET = { slug: 'wire-room', skinKey: 'wire-room', skinOverrides: null } as const

/** What a slot can read and call. */
export interface ComposerSlotContext {
  /** The release as the server last answered (null before the first save). */
  readonly release: ReleaseAuthorDto | null
  readonly fields: DraftFields
  readonly org: ReleaseOrgDto
  /** Why release is blocked (no headline), or null. Announce it beside a disabled Release. */
  readonly blockedReason: string | null
  /** The non-blocking headline-only note, or null. */
  readonly headlineOnlyNote: string | null
  /**
   * True when the sheet is read-only: a scheduled / pending / published release, OR a `reload`
   * state (nothing more can be saved here). Story 08's panel must not publish while it is set,
   * since the server may not hold the content on the sheet.
   */
  readonly locked: boolean
  /** New images held on the sheet for want of alt text (not saved). Story 08 should warn. */
  readonly heldImageCount: number
  /** An image or PDF is still uploading: it is not on the release yet. Do not publish. */
  readonly uploading: boolean
  /** The same, read now rather than at the last render (check it just before a request). */
  isUploading(): boolean
  readonly autosaveState: AutosaveState
  /** Saves every pending edit now. Story 08 awaits it before it publishes or schedules. */
  flush(): Promise<FlushResult>
  /** Hands back the DTO a schedule / publish call answered, so the next save has its version. */
  adoptRelease(release: ReleaseAuthorDto): void
  /** Says `text` once in the composer's polite activity region (NFR-001). */
  announce(text: string): void
  /** Moves focus to the ended notice (EndEx disabled what had it). */
  focusEndedNotice(): void
  /** The embargo being chosen (scenario-time ISO), or null: the sheet's release line follows. */
  setEmbargoTime(scenarioTime: string | null): void
  /** A publish was refused as stale: opens the conflict prompt on the server's copy. */
  reportConflict(current: ReleaseAuthorDto): void
}

export type ComposerSlot = ReactNode | ((context: ComposerSlotContext) => ReactNode)

export interface ReleaseComposerProps {
  /** The orgs this human may release as (never empty). */
  readonly orgs: readonly ReleaseOrgDto[]
  /** `revise`: update a published release (story 11). Default `compose`. */
  readonly mode?: 'compose' | 'revise'
  /** Revise: unsent work the sheet does not hold (the note), for the leave guard. */
  readonly unsavedExtra?: boolean
  /** The release being edited, or null for a new one. Read at mount; remount to replace. */
  readonly initialRelease: ReleaseAuthorDto | null
  readonly publishPanel?: ComposerSlot
  readonly returnedBanner?: ComposerSlot
  readonly wireRecord?: ComposerSlot
  /** The return still stands on a draft (the server clears it on the first saved edit). */
  readonly returnedBannerOnDraft?: boolean
  /** Called once with the id when the first save creates the draft. */
  readonly onCreated?: (id: string) => void
  /** Hide the PDF control when the document kind is unavailable (story 02 cut). Default true. */
  readonly documentsAvailable?: boolean
  /** The NFR-007 string; defaults to `CAPTURE_DISCLOSURE_DEFAULT`. */
  readonly disclosure?: string
  /** Test seam: the autosave debounce. */
  readonly debounceMs?: number
}

/** Why the org chip is read-only once a draft exists (the server fixes the org at creation). */
const FIXED_ORG_REASON = 'The organization is fixed once a draft is saved.'
const CREATING_ORG_REASON = 'The organization is fixed while the first save is in progress.'

const LOCKED_TEXT: Readonly<Record<string, string>> = {
  scheduled: 'This release is scheduled. It cannot be edited here.',
  pending_approval: 'This release is waiting for approval. It cannot be edited here.',
  published: 'This release has been published. It cannot be edited here.',
  retracted: 'This release was retracted. It cannot be edited here.',
}

function resolve(slot: ComposerSlot | undefined, context: ComposerSlotContext): ReactNode {
  return typeof slot === 'function' ? slot(context) : slot
}

export function ReleaseComposer({
  mode = 'compose',
  unsavedExtra = false,
  orgs,
  initialRelease: initialReleaseProp,
  publishPanel,
  returnedBanner,
  wireRecord,
  returnedBannerOnDraft = false,
  onCreated,
  documentsAvailable = true,
  disclosure = CAPTURE_DISCLOSURE_DEFAULT,
  debounceMs,
}: ReleaseComposerProps) {
  // Read once: the composer owns the release from the first render (the cache moves under it).
  const [initialRelease] = useState(initialReleaseProp)
  const firstOrg = orgs[0]
  const startOrg = orgs.find(o => o.personaId === initialRelease?.orgPersonaId) ?? firstOrg
  const [fields, setFields] = useState<DraftFields>(() => {
    if (initialRelease !== null) return fieldsFromRelease(initialRelease, startOrg)
    return startOrg === undefined ? emptyFields() : blankFields(startOrg)
  })
  const fieldsRef = useRef(fields)
  const [body, setBody] = useState(() => ({ epoch: 0, html: fields.bodyHtml }))
  const [announcement, setAnnouncement] = useState('')
  const [saveAnnouncement, setSaveAnnouncement] = useState('')
  const [chosenEmbargo, setEmbargoTime] = useState<string | null>(null)
  const saveAlternate = useRef(false)

  const org = orgs.find(o => o.personaId === fields.orgPersonaId) ?? startOrg

  const autosave = useReleaseAutosave({
    initialRelease,
    orgs,
    onCreated,
    ...(debounceMs === undefined ? {} : { debounceMs }),
  })
  const { markDirty, flush } = autosave
  const uploads = useUploadGate()
  const hasDataRouter = useContext(UNSAFE_DataRouterContext) !== null
  const release = autosave.release
  const ended = useExerciseEndedFlag()
  const revising = mode === 'revise' && release?.state === 'published'
  const locked = release !== null && !isEditableState(release.state) && !revising
  const savedTime = useSavedTime(autosave.savedAt)
  const conflictRef = useRef(autosave.conflict)
  useEffect(() => {
    conflictRef.current = autosave.conflict
  })

  // The org is the server's once a create has been started or has landed: snap the sheet to it
  // (a swap during the first save would otherwise PUT a different org, a 400 that cannot heal).
  const lockedOrgId = autosave.lockedOrgPersonaId
  useEffect(() => {
    if (lockedOrgId === null || fieldsRef.current.orgPersonaId === lockedOrgId) return
    const next = { ...fieldsRef.current, orgPersonaId: lockedOrgId }
    fieldsRef.current = next
    setFields(next)
  }, [lockedOrgId, fields.orgPersonaId])

  const announce = useCallback((text: string) => {
    // Screen readers skip a repeat of identical text: alternate a trailing no-break space.
    // (No ref: the slot context carries this, and is built during render.)
    setAnnouncement(previous => (previous === text ? `${text}\u00a0` : text))
  }, [])

  // Story 10: the desk's arrivals are spoken here, so the page keeps one activity region.
  useDeskArrivals(announce)

  const endedNoticeRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLFieldSetElement>(null)
  // A request, not a ref read: this callback is handed out during render (the slot context).
  const [noticeFocus, setNoticeFocus] = useState(0)
  const focusEndedNotice = useCallback(() => setNoticeFocus(n => n + 1), [])
  useEffect(() => {
    if (noticeFocus > 0) endedNoticeRef.current?.focus()
  }, [noticeFocus])

  // EndEx disables the panel: a keyboard user inside it is moved to what says why.
  const saidByFocus = useRef(false)
  useLayoutEffect(() => {
    if (!ended) {
      saidByFocus.current = false
      return
    }
    const inPanel = panelRef.current?.contains(document.activeElement) === true
    // With a confirm open, focus moves (and the words are read) when it closes.
    saidByFocus.current = inPanel || document.activeElement?.closest('[data-release-confirm]') != null
    if (inPanel) endedNoticeRef.current?.focus()
  }, [ended])

  // Said once: by focus (above, or when the confirm closes), else by the page's one region.
  useEffect(() => {
    if (ended && !saidByFocus.current) announce(ENDED_SHEET_TEXT)
  }, [ended, announce])

  const announceSave = useCallback((text: string) => {
    saveAlternate.current = !saveAlternate.current
    setSaveAnnouncement(saveAlternate.current ? text : `${text}\u00a0`)
  }, [])

  // Announce save transitions once: the first save, a recovery, a failure, a conflict.
  const previousState = useRef(autosave.state)
  const announcedFirstSave = useRef(initialRelease !== null)
  useEffect(() => {
    const previous = previousState.current
    previousState.current = autosave.state
    if (previous === autosave.state) return
    if (autosave.state === 'saved' && (!announcedFirstSave.current || previous === 'error' || previous === 'conflict')) {
      announcedFirstSave.current = true
      announceSave(autosaveText('saved', savedTime))
    } else if (autosave.state === 'error') {
      announceSave(`Not saved. ${autosave.note ?? 'Your text is kept. Choose Retry.'}`)
    } else if (autosave.state === 'reload') {
      announceSave(`Not saved. ${autosave.note ?? 'Reload to continue.'}`)
    } else if (autosave.state === 'rejected') {
      announceSave(`Not saved. ${autosave.note ?? ''}`.trim())
    } else if (autosave.state === 'conflict') {
      // Name only the buttons the prompt actually shows.
      const theirs = conflictRef.current
      announceSave(
        theirs === null
          ? 'This release was changed elsewhere and the latest copy could not be loaded. '
            + 'Choose Try loading their version again.'
          : !isEditableState(theirs.state)
            ? 'This release was changed elsewhere and can no longer be edited here. '
                + 'Choose Load their version.'
            : 'This release was changed elsewhere. Choose to load their version or keep yours.',
      )
    }
  }, [autosave.state, autosave.note, savedTime, announceSave])

  const update = useCallback((patch: Partial<DraftFields>) => {
    const next = { ...fieldsRef.current, ...patch }
    fieldsRef.current = next
    setFields(next)
    markDirty(next)
  }, [markDirty])

  const reloadTheirs = async () => {
    const copy = await autosave.reloadConflict()
    // Name only the buttons the prompt will now show.
    announceSave(
      copy === null
        ? 'Their version still could not be loaded. Try again in a moment.'
        : isEditableState(copy.state)
          ? 'Their version loaded. Choose Load their version or Keep mine.'
          : 'Their version loaded. It can no longer be edited here. Choose Load their version.',
    )
  }

  const blur = useCallback(() => {
    void flush()
  }, [flush])

  const replaceFields = (next: DraftFields) => {
    fieldsRef.current = next
    setFields(next)
    setBody(previous => ({ epoch: previous.epoch + 1, html: next.bodyHtml }))
  }

  if (org === undefined) return null

  const held = heldImageCount(fields, release)
  const reason = blockedReason(fields)
  const note = headlineOnlyNote(fields)
  const slotContext: ComposerSlotContext = {
    release,
    fields,
    org,
    blockedReason: reason,
    headlineOnlyNote: note,
    locked: locked || autosave.state === 'reload',
    heldImageCount: held,
    uploading: uploads.uploading,
    isUploading: uploads.isUploading,
    autosaveState: autosave.state,
    flush: autosave.flush,
    adoptRelease: autosave.adoptRelease,
    announce,
    focusEndedNotice,
    setEmbargoTime,
    // The rendered `fields` are only a fallback: the hook compares its own LIVE copy of anything
    // typed since (reading `fieldsRef` here would be a ref read during render, which lint bars).
    reportConflict: current => autosave.reportConflict(current, fields, org),
  }
  // A scheduled release says its own embargo; a draft says the one being chosen (D4-003).
  const embargoTime = release?.state === 'scheduled'
    ? release.scheduledScenarioTime
    : locked ? null : chosenEmbargo
  const panel = resolve(publishPanel, slotContext)
  // The server sends it only for a draft whose refused schedule is still the latest news.
  const refused = !revising && release?.state === 'draft' ? release.scheduleRefused ?? null : null
  const banner = release?.state === 'returned'
    || (release?.state === 'draft' && returnedBannerOnDraft)
    ? resolve(returnedBanner, slotContext)
    : null
  const theirs = autosave.conflict
  // `unsaved` alone: a conflict where the sheet IS their copy has nothing to lose.
  const stuck = autosave.unsaved
  const unsent = revising
    && (unsavedExtra || describeChanges(fields, release, org).length > 0)
  // A debounced edit that EndEx stopped from saving is still unsaved.
  const guardActive = stuck || held > 0 || unsent || (ended && autosave.state === 'saving')
  const guardMessage = revising
    ? 'Your changes have not been posted. If you leave, they will be lost.'
    // After EndEx nothing more saves; and never name an image when none is held.
    : stuck || ended || held === 0
      ? 'Your latest changes have not been saved. If you leave, they will be lost.'
      : 'An image has no description yet, so it has not been saved. If you leave, it will be lost.'
  const changed = theirs === null ? [] : describeChanges(fields, theirs, org)
  const theirsLocked = theirs !== null && !isEditableState(theirs.state)

  return (
    <OutletSkinScope outlet={WIRE_ROOM_OUTLET}>
      <div className={styles.ground} data-testid="release-composer">
        <div className={styles.layout}>
          <div className={styles.sheetColumn}>
            <div role="status" aria-live="polite" aria-atomic="true" className={styles.srOnly} data-testid="composer-live">
              {announcement}
            </div>
            <div role="status" aria-live="polite" aria-atomic="true" className={styles.srOnly} data-testid="autosave-live">
              {saveAnnouncement}
            </div>

            {hasDataRouter
              ? <UnsavedGuard active={guardActive} message={guardMessage} />
              : null}

            <div className={styles.topRow}>
              <ReleasingAsChip
                orgs={orgs}
                current={org}
                disabled={
                  ended || locked || release !== null || lockedOrgId !== null || autosave.creating
                  || autosave.state === 'reload'
                }
                fixedReason={
                  locked
                    ? undefined
                    : autosave.creating && release === null
                      ? CREATING_ORG_REASON
                      : release !== null || lockedOrgId !== null ? FIXED_ORG_REASON : undefined
                }
                onSelect={next => update({ orgPersonaId: next.personaId, contactOverride: null })}
              />
              {ended || locked || revising ? null : <AutosaveStatus
                state={autosave.state}
                savedAt={autosave.savedAt}
                note={autosave.note}
                onRetry={() => void autosave.retry()}
              />}
            </div>
            <p className={styles.help} data-testid="capture-disclosure">{disclosure}.</p>
            {/* Spoken through `composer-live`: the page keeps one activity region. */}
            <div
              ref={endedNoticeRef}
              tabIndex={-1}
              role={ended ? 'note' : undefined}
              data-testid="ended-notice"
            >
              {ended
                ? (
                  <div className={styles.note}>
                    <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden="true" />
                    <span>{ENDED_SHEET_TEXT}</span>
                  </div>
                )
                : null}
            </div>
            {revising
              ? (
                <div className={styles.note} data-testid="revise-note">
                  <FontAwesomeIcon icon={faCircleInfo} aria-hidden="true" />
                  <span>
                    You are updating a published release. Nothing changes until you confirm.
                  </span>
                </div>
              )
              : null}

            {locked
              ? (
                <div className={styles.note} data-testid="locked-note">
                  <FontAwesomeIcon icon={faCircleInfo} aria-hidden="true" />
                  <span>{LOCKED_TEXT[release.state] ?? 'This release cannot be edited here.'}</span>
                  {release.state === 'scheduled' && release.scheduledScenarioTime !== null
                    ? <ScheduledChip scheduledScenarioTime={release.scheduledScenarioTime} />
                    : null}
                </div>
              )
              : null}

            {autosave.state === 'conflict'
              ? (
                <section className={styles.conflict} aria-labelledby="conflict-title" data-testid="conflict-prompt">
                  <h2 id="conflict-title" className={styles.conflictTitle}>
                    <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden="true" />
                    This release was changed elsewhere
                  </h2>
                  <p className={styles.conflictLead}>
                    Your text is still on the sheet and nothing has been lost.
                    {theirs === null
                      ? ' The latest saved copy could not be loaded just now.'
                      : changed.length > 0
                        ? ' These differ from the saved copy:'
                        : ' The saved copy has the same content.'}
                  </p>
                  {changed.length > 0
                    ? (
                      <ul className={styles.conflictList}>
                        {changed.map(field => <li key={field}>{CHANGED_FIELD_LABEL[field]}</li>)}
                      </ul>
                    )
                    : null}
                  {theirs !== null && theirsLocked
                    ? (
                      <p className={styles.conflictTheirs} data-testid="conflict-locked">
                        {LOCKED_TEXT[theirs.state] ?? 'That copy cannot be edited here.'}
                        {' '}Your text stays on this sheet until you load it.
                      </p>
                    )
                    : null}
                  {theirs !== null && (theirs.headline !== '' || theirs.bodyHtml !== '')
                    ? (
                      <p className={styles.conflictTheirs}>
                        {`Their version: \u201c${theirs.headline}\u201d ${bodyPreview(theirs.bodyHtml, 140)}`}
                      </p>
                    )
                    : null}
                  <div className={styles.conflictActions}>
                    {theirs === null
                      ? (
                        <button type="button" className={styles.pill} onClick={() => void reloadTheirs()}>
                          Try loading their version again
                        </button>
                      )
                      : (
                        <button
                          type="button"
                          className={styles.pill}
                          onClick={() => {
                            const taken = autosave.takeTheirs()
                            if (taken !== null) replaceFields(fieldsFromRelease(taken, org))
                          }}
                        >
                          Load their version
                        </button>
                      )}
                    {theirs === null || theirsLocked
                      ? null
                      : (
                        <button type="button" className={styles.pill} onClick={() => void autosave.keepMine()}>
                          Keep mine
                        </button>
                      )}
                  </div>
                </section>
              )
              : null}

            {refused === null
              ? null
              : (
                <div className={styles.slot}>
                  <ScheduleRefusedNotice dueScenarioTime={refused.dueScenarioTime} />
                </div>
              )}

            {banner !== null && banner !== undefined && banner !== false
              ? <div className={styles.slot} data-testid="returned-banner-slot">{banner}</div>
              : null}

            <ReleaseSheet
              org={org}
              fields={fields}
              embargoTime={embargoTime}
              locked={ended || locked || autosave.state === 'reload'}
              bodyKey={`${body.epoch}`}
              initialBodyHtml={body.html}
              headlineOnlyNote={note}
              blockedReason={reason}
              onHeadline={headline => update({ headline })}
              onDateline={dateline => update({ dateline })}
              onBody={bodyHtml => update({ bodyHtml })}
              onContact={contactOverride => update({ contactOverride })}
              onDocument={document => update({ document })}
              onImages={images => update({ images })}
              onBlurSave={blur}
              onAnnounce={announce}
              onUploading={uploads.report}
              datelineLocked={revising}
              isLocked={() => ended || (!revising && !autosave.isOpenForEdit())}
              documentsAvailable={documentsAvailable}
            />
            {resolve(wireRecord, slotContext)}
          </div>

          {panel !== null && panel !== undefined && panel !== false
            ? (
              <aside className={styles.panel} aria-label="Release options" data-testid="publish-panel-slot">
                {/* Always present, so the panel is never remounted. Disables its Send controls. */}
                <fieldset ref={panelRef} className={styles.plainGroup} disabled={ended}>
                  {panel}
                </fieldset>
              </aside>
            )
            : null}
        </div>
      </div>
    </OutletSkinScope>
  )
}

function emptyFields(): DraftFields {
  return {
    orgPersonaId: '',
    headline: '',
    bodyHtml: '',
    dateline: '',
    contactOverride: null,
    document: null,
    images: [],
  }
}
