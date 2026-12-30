/**
 * features/controller/content/ContentEditorView.tsx
 * ---------------------------------------------------------------------------
 * The editor slot's HOST (story 17 ACs "Editor slot", "Publish controls", "Publish options",
 * "Feature/pin and background"). STAFF world: COBRA fields and buttons, FontAwesome, MUI 9
 * `sx`-only. It wraps the registered kind editor (`kindEditors.ts`) with everything the kind should
 * not have to build:
 *
 *   header         back, kind, status chip, "Engine draft" flag, the AMBIENT SAVE STATUS (a polite
 *                  live region: "Saving…" / "All changes saved" / "Unsaved changes" ...);
 *   conflict       a 409 -> a reload prompt (`Reload latest version`), autosave stopped;
 *   validation     the server's messages, in an alert, also handed to the editor;
 *   shell fields   outlet, FEATURED RANK (PRT-004) and BACKGROUND tag (PRT-031): staff-only, never
 *                  visible to participants (XC-002);
 *   the editor     `<Editor draft onChange ... />`, or the "No editor for this kind" placeholder;
 *   actions        per status: Save draft · Publish now · Schedule · Unschedule · Revise ·
 *                  Retract · Restore · Delete · Add to inject queue (only once story 16
 *                  registers its handler);
 *   preview        "Preview as participant" beside the editor (`ContentPreviewPane`).
 *
 * NO EDITOR REGISTERED (review H-1). The view still opens and every LIFECYCLE action works
 * (Publish, Schedule, Unschedule, Retract, Restore, Delete, Feature); only editing needs an editor,
 * so Save, Revise and the draft-edit shell fields are absent and the placeholder stands where the
 * editor would be. An engine draft is therefore publishable before any channel ships an editor.
 *
 * CONFLICT (review M-6). On a 409 the editor goes read-only and the banner offers "Reload latest
 * version" (discards local edits) or "Overwrite with my version" (one confirmation, then re-sends
 * what was typed over the server's current version).
 *
 * LEAVING (review M-2). "Back to list" flushes a pending create / edit save first; a held revise
 * draft, a failed save or an unresolved conflict asks before discarding.
 *
 * NOTHING PUBLISHES ON A SAVE: autosave and "Save draft" only create / update
 * a draft. Publishing is
 * its own dialog (`PublishDialog`), each destructive action its own single confirmation.
 *
 * KEYBOARD. Ctrl/Cmd+S saves the draft (hint shown next to the button). Every action is a real
 * button, so it is reachable without the chord.
 */

import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faArrowLeft,
  faBan,
  faBolt,
  faCalendarCheck,
  faCalendarXmark,
  faCircleExclamation,
  faCloudArrowUp,
  faEye,
  faFloppyDisk,
  faListCheck,
  faPenToSquare,
  faRobot,
  faRotateLeft,
  faRotateRight,
  faTrash,
} from '@fortawesome/free-solid-svg-icons'
import { usePlatformModifier } from '@/core/hooks/usePlatformModifier'
import { CobraTextField } from '@/theme/styledComponents'
import { useStaffPersonas } from '@/features/personas'
import type {
  ChannelContentStaffDto,
  ContentKind,
  JsonObject,
} from '@/features/channels/contract'
import { AttachToInjectDialog } from './AttachToInjectDialog'
import { useOptionalSession } from '@/core/auth'
import { NavigationGuard } from './NavigationGuard'
import { useInDataRouter, useLeaveWarning } from './useLeaveGuards'
import { ContentButton } from './ContentButton'
import { NoOutletNotice } from './NoOutletNotice'
import { ContentPreviewPane } from './ContentPreviewPane'
import { ContentStatusChip } from './ContentStatusChip'
import {
  KIND_CHANNEL,
  KIND_LABELS,
  STATUS_TONES,
  actionsFor,
  isEngineDraft,
  type StatusActions,
} from './contentVocabulary'
import { isScheduledPublishOffered } from '@/core/config/offeredFeatures'
import { ContentEditorBoundary } from './ContentEditorBoundary'
import { errorMessages } from './contentErrors'
import { useContentInjectAttach } from './contentInjectSeam'
import {
  contentKindEditorsVersion,
  getContentKindEditor,
  subscribeContentKindEditors,
  type ContentEditableFields,
  type ContentSaveState,
} from './kindEditors'
import { PublishDialog } from './PublishDialog'
import { RetractDialog } from './RetractDialog'
import { ReviseDialog } from './ReviseDialog'
import { ScheduleDialog } from './ScheduleDialog'
import { ScheduleFailureNotice } from './ScheduleFailureNotice'
import { SimpleConfirmDialog } from './SimpleConfirmDialog'
import { useContentActions } from './useContentData'
import { useDraftEditor } from './useDraftEditor'
import { noticeWithWarnings, sideEffectWarningsOf } from './sideEffectWarnings'
import type { ContentPublishResponse, StaffOutletDto } from './types'
import { RANK_MESSAGE, isBackgroundOnlyChange, parseRank } from './draftModel'

export interface ContentEditorViewProps {
  readonly kind: ContentKind
  /** The saved item, or `null` for a new draft. */
  readonly initialItem: ChannelContentStaffDto | null
  readonly outlets: readonly StaffOutletDto[]
  /** A controller: the only role that may change anything. */
  readonly canControl: boolean
  /** Opens the preview straight away (the run sheet's Preview link, the row's Preview button). */
  readonly startWithPreview?: boolean
  /** A scenario instant (ISO) the FIRST Schedule dialog of this view offers; later ones do not. */
  readonly firstScheduleTime?: string | null
  /** A new draft from a link only: the zone its editor may start on (`NewDraftStart`). */
  readonly startingZone?: string | null
  readonly onBack: () => void
  /** A calm one-line outcome for the shell's status line ("Published.", warnings ...). */
  readonly onNotice: (message: string) => void
}

const SAVE_TEXT: Readonly<Record<ContentSaveState, string>> = {
  idle: 'No changes yet',
  dirty: 'Unsaved changes',
  saving: 'Saving…',
  saved: 'All changes saved',
  error: 'Not saved: see the messages above',
  conflict: 'Not saved: this item changed elsewhere',
}

/** Most save passes `ensureSaved` makes before giving up (each saves what was typed meanwhile). */
const MAX_SAVE_PASSES = 5

/** What "Overwrite with my version" will actually do, by the status of the other person's item. */
function overwriteText(headline: string, theirs: ChannelContentStaffDto['status'] | null): string {
  if (theirs === 'published') {
    return `Someone else published "${headline}". Nothing is overwritten: your changes are kept `
      + 'here as a pending revision, and you can publish them with Revise.'
  }
  if (theirs === 'retracted') {
    return `Someone else retracted "${headline}". Nothing is overwritten: your changes are kept `
      + 'here but cannot be saved until it is restored.'
  }
  return `Someone else changed "${headline}". Overwriting keeps what you typed and replaces their `
    + 'latest version with it. Their changes are lost.'
}

type RereadType = 'publish' | 'schedule' | 'retract' | 'restore'

/** What re-reading the item found when a dialog opened. */
interface FreshCheck {
  /** The server's current item (`null` for a draft that was never saved). */
  readonly item: ChannelContentStaffDto | null
  /** Its version or status differs from what this view held. */
  readonly changed: boolean
  /** The action the dialog performs still applies to the item's current status. */
  readonly applicable: boolean
  /** The re-read failed or timed out: the dialog opens anyway with a "could not re-check" note. */
  readonly failed: boolean
}

/** How long Publish / Schedule wait for the re-read before opening without it. */
const REREAD_TIMEOUT_MS = 4000

const APPLICABLE: Readonly<Record<RereadType, (allowed: StatusActions) => boolean>> = {
  publish: allowed => allowed.canPublish,
  schedule: allowed => allowed.canSchedule,
  retract: allowed => allowed.canRetract,
  restore: allowed => allowed.canRestore,
}

const ACTION_WORDS: Readonly<Record<RereadType, string>> = {
  publish: 'Publish',
  schedule: 'Schedule',
  retract: 'Retract',
  restore: 'Restore',
}

type DialogState =
  | { readonly type: 'publish' }
  | { readonly type: 'schedule' }
  | { readonly type: 'revise' }
  | { readonly type: 'retract' }
  | { readonly type: 'restore' }
  | { readonly type: 'delete' }
  | { readonly type: 'attach' }
  | { readonly type: 'unschedule' }
  | { readonly type: 'overwrite' }
  | { readonly type: 'discard', readonly why: string }
  | null

export function ContentEditorView({
  kind,
  initialItem,
  outlets,
  canControl,
  startWithPreview = false,
  firstScheduleTime = null,
  startingZone = null,
  onBack,
  onNotice,
}: ContentEditorViewProps) {
  const channelOutlets = outlets.filter(outlet => outlet.channelId === KIND_CHANNEL[kind])
  const [dialog, setDialog] = useState<DialogState>(null)
  const [scheduleDefault, setScheduleDefault] = useState(firstScheduleTime)
  // True from the click on Publish / Schedule until its dialog opens (saving, re-reading).
  const [opening, setOpening] = useState(false)
  // What the last re-read found when a dialog opened (see `reread`).
  const hasSession = useOptionalSession() !== undefined
  const [fresh, setFresh] = useState<FreshCheck | null>(null)
  // The dialog the user currently has open (a late re-read result applies only to this one).
  const liveDialog = useRef<DialogState>(null)
  // While a publish / schedule / attach dialog is open (or opening) the text on screen is the text
  // that publishes: autosave is held and the editor and shell fields are read-only (review M1).
  const publishing = opening
    || dialog?.type === 'publish' || dialog?.type === 'schedule' || dialog?.type === 'attach'
  const editor = useDraftEditor({
    kind,
    initialItem,
    // A kind that owns its outlet (release) starts with none: the editor sets it from the org.
    defaultOutletId: getContentKindEditor(kind)?.ownsOutlet === true ? '' : channelOutlets[0]?.id ?? '',
    hold: publishing,
    onFlushFailed: messages => onNotice(`Not saved: ${messages.join(' ')}`),
  })
  const { mode, draft, item, saveState, validation, conflict } = editor
  // Held here, not in the editor, so a re-mounted form (`draftEpoch`) cannot apply it again.
  // `initialItem` and `startingZone` never change for a mounted view: the shell keys it.
  const [pendingZone, setPendingZone] = useState(initialItem === null ? startingZone : null)
  const zoneSpent = useRef(false)
  const settleStart = (seed?: () => Partial<ContentEditableFields> | undefined): void => {
    if (zoneSpent.current) return
    zoneSpent.current = true
    const seeded = seed?.()
    if (seeded) editor.seed(seeded)
    setPendingZone(null)
  }
  const actions = useContentActions()
  const attach = useContentInjectAttach()
  const { chord } = usePlatformModifier()
  // INCLUDING archived (#53): the outlet's paired persona is a lookup and must still resolve.
  const { personas, loading: personasLoading } = useStaffPersonas(true)
  const inDataRouter = useInDataRouter()
  const [previewOpen, setPreviewOpen] = useState(startWithPreview)
  const [busyAction, setBusyAction] = useState(false)
  const [actionErrors, setActionErrors] = useState<readonly string[]>([])
  // The action bar is a long scroll below this message: bring the reason a button "did nothing" into view.
  const actionErrorsRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (actionErrors.length > 0) actionErrorsRef.current?.scrollIntoView?.({ block: 'center' })
  }, [actionErrors])
  const [rankText, setRankText] = useState(() => (initialItem?.featuredRank ?? '').toString())
  const [rankEpoch, setRankEpoch] = useState(0)
  // Re-sync the rank box whenever the draft is replaced wholesale (a reload, a feature, a publish).
  if (rankEpoch !== editor.draftEpoch) {
    setRankEpoch(editor.draftEpoch)
    setRankText(draft.featuredRank === null ? '' : String(draft.featuredRank))
  }

  // Re-render when a channel registers its editor after this view mounted.
  useSyncExternalStore(
    subscribeContentKindEditors,
    contentKindEditorsVersion,
    contentKindEditorsVersion,
  )
  const registered = getContentKindEditor(kind)
  const Editor = registered?.component
  const ownsDelivery = registered?.ownsDeliveryOptions === true
  const ownsOutlet = registered?.ownsOutlet === true
  // A kind that owns its outlet never needs "an" outlet, but may need the channel's standard one
  // (the release: The Wire Room, which its newsrooms hang under). Null when nothing is missing.
  const missingOutletName = ownsOutlet
    ? registered?.missingStandardOutlet?.(channelOutlets) ?? null
    : null

  const status = item?.status ?? 'draft'
  const allowed = actionsFor(status)
  const published = status === 'published'
  const retracted = status === 'retracted'
  const readOnly = !canControl || retracted
  /**
   * The editor and the shell-owned fields are read-only while a conflict is unresolved and while a
   * publish / schedule dialog is open or opening.
   */
  const frozen = readOnly || conflict !== null || publishing
  /** Editing (Save, Revise, the draft fields) needs a registered editor. */
  const canEditFields = canControl && !retracted && Editor !== undefined
  const outlet = outlets.find(candidate => candidate.id === (item?.outlet.id ?? draft.outletId))
  const outletHandle = outlet?.pairedPersonaId
    ? personas.find(persona => persona.id === outlet.pairedPersonaId)?.handle ?? null
    : null
  const suggestedSeverity = item ? registered?.suggestAlert?.(item)?.severity ?? null : null
  const engineDraft = item ? isEngineDraft(item) : false

  const patch = (change: Partial<ContentEditableFields>): void => editor.change(change)

  /**
   * Saves any pending draft first (publishing / scheduling act on the SAVED item). `save()` joins
   * the serialized chain and sends nothing when there is nothing new. It then LOOPS, bounded, until
   * no change is pending, so an edit made while the save was in flight is saved too and the
   * dialog never opens on older text (review M1). Giving up says so instead of staying silent.
   */
  const ensureSaved = async (): Promise<boolean> => {
    for (let attempt = 0; attempt < MAX_SAVE_PASSES; attempt += 1) {
      if (!(await editor.save())) return false
      if (!editor.hasPendingChanges()) return true
    }
    if (!editor.hasPendingChanges()) return true
    setActionErrors(['Still saving. Try again.'])
    return false
  }

  /**
   * Re-reads the item for a dialog that acts on the server's CURRENT item (publish, schedule,
   * retract, restore) and reports whether its version or status differs from this view's. It never
   * throws: a failed read is `failed: true` (the server's transition rules stay the real gate and
   * its refusal is shown in the dialog). It changes no state; the caller applies the result only if
   * the dialog it was for is still the live one (review M6 and the re-read safety rule).
   */
  const fetchFresh = async (type: RereadType): Promise<FreshCheck> => {
    const known = editor.itemNow()
    if (known === null) return { item: null, changed: false, applicable: true, failed: false }
    try {
      const current = await actions.get(known.id)
      const changed = current.version !== known.version || current.status !== known.status
      return {
        item: current,
        changed,
        applicable: APPLICABLE[type](actionsFor(current.status)),
        failed: false,
      }
    } catch {
      return { item: null, changed: false, applicable: true, failed: true }
    }
  }

  /** Applies a re-read result: adopt a changed item when no local edits would be lost. */
  const applyFresh = (check: FreshCheck): void => {
    const adoptable = check.changed && check.item !== null && !editor.hasPendingChanges()
    if (adoptable && check.item !== null) editor.adopt(check.item)
    setFresh(check)
  }

  const open = async (next: NonNullable<DialogState>): Promise<void> => {
    setActionErrors([])
    setFresh(null)
    const publishLike = next.type === 'publish' || next.type === 'schedule'
    if (next.type === 'retract' || next.type === 'restore') {
      // Safety controls open AT ONCE; the re-read runs behind the open dialog and is ignored if
      // the dialog was closed or replaced, or the item view changed, by the time it returns.
      const itemId = editor.itemNow()?.id
      liveDialog.current = next
      setDialog(next)
      void fetchFresh(next.type).then(check => {
        if (liveDialog.current !== next || editor.itemNow()?.id !== itemId) return
        applyFresh(check)
      })
      return
    }
    if (publishLike || next.type === 'attach') setOpening(true)
    try {
      if (publishLike || next.type === 'attach') {
        if (!(await ensureSaved())) return
      }
      if (publishLike) {
        const readiness = registered?.isReadyToPublish?.(editor.draftNow())
        if (readiness && !readiness.ready) {
          setActionErrors([readiness.message ?? 'This item is not ready to publish.'])
          return
        }
        const timedOut: FreshCheck = { item: null, changed: false, applicable: true, failed: true }
        const check = await Promise.race([
          fetchFresh(next.type as RereadType),
          new Promise<FreshCheck>(resolve => {
            setTimeout(() => resolve(timedOut), REREAD_TIMEOUT_MS)
          }),
        ])
        applyFresh(check)
      }
      liveDialog.current = next
      setDialog(next)
    } finally {
      setOpening(false)
    }
  }

  /** Back to the list without losing work: flush a pending save, confirm before discarding. */
  const leave = async (): Promise<void> => {
    if (!editor.hasPendingChanges()) {
      onBack()
      return
    }
    if (conflict !== null) {
      setDialog({ type: 'discard', why: 'This item changed elsewhere and your changes were not saved.' })
      return
    }
    if (mode === 'revise') {
      setDialog({ type: 'discard', why: 'Your changes are held until you publish a revision.' })
      return
    }
    if (await editor.save()) onBack()
    else setDialog({ type: 'discard', why: 'Your changes could not be saved.' })
  }

  const close = (): void => {
    liveDialog.current = null
    // The first Schedule dialog has been used (confirmed or cancelled): later ones start as usual.
    if (dialog?.type === 'schedule') setScheduleDefault(null)
    setDialog(null)
  }

  const afterPublish = (result: ContentPublishResponse): void => {
    editor.adopt(result.item)
    close()
    onNotice(result.sideEffectWarnings.length > 0
      ? `Published. ${result.sideEffectWarnings.join(' ')}`
      : 'Published.')
  }

  /**
   * Feature / unfeature: only the item and its featured rank change. The working draft is KEPT, so
   * edits held for a revise survive, and `draftEpoch` does not move (review M3).
   */
  const setRank = async (rank: number | null): Promise<void> => {
    if (item === null) return
    setBusyAction(true)
    setActionErrors([])
    try {
      const featured = await actions.feature(item.id, rank)
      editor.adoptFeatured(featured)
      setRankText(featured.featuredRank === null ? '' : String(featured.featuredRank))
      onNotice(rank === null ? 'Removed from featured.' : `Featured at rank ${rank}.`)
    } catch (error) {
      setActionErrors(errorMessages(error))
    } finally {
      setBusyAction(false)
    }
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault()
      if (canEditFields && !frozen && mode !== 'revise') void editor.save()
    }
  }

  const dialogItem = fresh?.item ?? item
  const staleBlocked = fresh !== null && !fresh.applicable
  /** What to show inside a re-read dialog when the item changed or the action no longer applies. */
  const staleNotice = (type: RereadType): ReactNode => {
    if (fresh?.failed) {
      return (
        <Box data-testid="stale-item-notice" sx={{ fontSize: 13, fontWeight: 600 }}>
          Could not re-check this item. The server will refuse if it has changed.
        </Box>
      )
    }
    if (fresh === null || fresh.item === null || (!fresh.changed && fresh.applicable)) return null
    const now = `"${fresh.item.headline}", ${STATUS_TONES[fresh.item.status].label.toLowerCase()}`
    return (
      <Box role="alert" data-testid="stale-item-notice" sx={{ fontSize: 13, fontWeight: 600 }}>
        {fresh.changed ? `This item changed since you opened it. It is now ${now}. ` : ''}
        {fresh.applicable
          ? ''
          : `${ACTION_WORDS[type]} is no longer available for an item that is ${
            STATUS_TONES[fresh.item.status].label.toLowerCase()}.`}
      </Box>
    )
  }

  // Leaving the page (tab close, in-app navigation) must not lose text: warn while changes are
  // pending, held (revise), refused or in conflict (review M2). Dialog states never count.
  // With no session (expired, signed out) never block: the app is redirecting to sign-in.
  const atRisk = hasSession && canEditFields
    && (saveState === 'dirty' || saveState === 'saving' || saveState === 'error' || conflict !== null)
  useLeaveWarning(atRisk)
  const guardWhy = conflict !== null
    ? 'This item changed elsewhere and your changes were not saved.'
    : mode === 'revise'
      ? 'Your changes are held until you publish a revision.'
      : 'Your changes could not be saved.'
  const guardFlush = conflict === null && mode !== 'revise' ? editor.save : null

  const parsedRank = parseRank(rankText)
  const rankNumber = parsedRank.rank
  const rankInvalid = !parsedRank.valid
  /**
   * A rank typed into the DRAFT box that is not a positive whole number blocks save and publish.
   */
  const blockedByRank = rankInvalid && !published
  const selectableOutlets = channelOutlets.filter(
    candidate => candidate.enabled || candidate.id === draft.outletId,
  )

  return (
    <Box
      data-testid="content-editor-view"
      data-mode={mode}
      onKeyDown={onKeyDown}
      sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}
    >
      {/* Header */}
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, flexWrap: 'wrap' }}>
        <ContentButton icon={faArrowLeft} label="Back to list" testId="editor-back" onClick={() => void leave()} />
        <Box component="h2" sx={{ m: 0, fontSize: 18, fontWeight: 800 }} data-testid="editor-title">
          {item === null ? `New ${KIND_LABELS[kind].toLowerCase()}` : mode === 'revise' ? 'Revise' : retracted ? 'Retracted item' : 'Edit'}
        </Box>
        {item ? <ContentStatusChip status={item.status} /> : null}
        {engineDraft ? (
          <Box component="span" data-testid="engine-draft-flag" sx={{ display: 'inline-flex', gap: 0.5, alignItems: 'center', fontSize: 12, fontWeight: 700 }}>
            <FontAwesomeIcon icon={faRobot} aria-hidden="true" />
            Engine draft
          </Box>
        ) : null}
        <Box sx={{ flex: 1 }} />
        {canEditFields ? (
          <Box
            role="status"
            aria-live="polite"
            data-testid="save-status"
            data-state={saveState}
            sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75, fontSize: 12, color: 'text.secondary' }}
          >
            <FontAwesomeIcon icon={saveState === 'saving' ? faRotateRight : saveState === 'saved' ? faCloudArrowUp : faFloppyDisk} aria-hidden="true" />
            {mode === 'revise' && saveState === 'dirty' ? 'Changes held until you publish a revision' : SAVE_TEXT[saveState]}
          </Box>
        ) : null}
      </Box>

      {engineDraft ? (
        <Box data-testid="engine-draft-banner" sx={{ fontSize: 13, color: 'text.secondary' }}>
          This draft came from the engine. It publishes only when a controller publishes it.
        </Box>
      ) : null}

      <ScheduleFailureNotice item={item} />

      {conflict ? (
        <Box
          role="alert"
          data-testid="conflict-banner"
          sx={{ border: '1px solid', borderColor: 'divider', borderRadius: '6px', p: 1.25, display: 'flex', gap: 1.5, alignItems: 'center', flexWrap: 'wrap' }}
        >
          <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" />
          <Box sx={{ flex: '1 1 240px', fontSize: 13 }}>
            {conflict.messages.join(' ')} Reloading shows the latest version and discards your unsaved
            changes; overwriting keeps what you typed and replaces the latest version with it.
          </Box>
          <ContentButton
            kind="primary"
            icon={faRotateRight}
            label="Reload latest version"
            testId="conflict-reload"
            onClick={() => void editor.reload()}
          />
          {canControl && !retracted ? (
            <ContentButton
              kind="danger"
              icon={faFloppyDisk}
              label="Overwrite with my version"
              testId="conflict-overwrite"
              onClick={() => setDialog({ type: 'overwrite' })}
            />
          ) : null}
        </Box>
      ) : null}

      {validation.messages.length > 0 ? (
        <Box role="alert" data-testid="validation-messages" sx={{ display: 'flex', gap: 1, fontSize: 13 }}>
          <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" style={{ marginTop: 3, color: '#c11b17' }} />
          <Box component="ul" sx={{ m: 0, pl: 0, listStyle: 'none' }}>
            {validation.messages.map(message => <li key={message}>{message}</li>)}
          </Box>
        </Box>
      ) : null}
      {actionErrors.length > 0 ? (
        <Box ref={actionErrorsRef} role="alert" data-testid="action-errors" sx={{ display: 'flex', gap: 1, fontSize: 13 }}>
          <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" style={{ marginTop: 3, color: '#c11b17' }} />
          <Box component="ul" sx={{ m: 0, pl: 0, listStyle: 'none' }}>
            {actionErrors.map(message => <li key={message}>{message}</li>)}
          </Box>
        </Box>
      ) : null}

      {item === null && (ownsOutlet ? missingOutletName !== null : channelOutlets.length === 0) ? (
        <NoOutletNotice
          channel={KIND_CHANNEL[kind]}
          canAdd={canControl}
          outletName={missingOutletName ?? undefined}
          // A kind that owns its outlet sets it itself (a release never files under the Wire Room).
          onAdded={outletId => { if (!ownsOutlet) editor.change({ outletId }) }}
        />
      ) : null}

      <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: previewOpen ? { xs: '1fr', lg: '1fr 1fr' } : '1fr', alignItems: 'start' }}>
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, minWidth: 0 }}>
          {/* Shell-owned fields: staff-only, never shown to participants (XC-002). */}
          <Box
            role="group"
            aria-label="Placement"
            data-testid="shell-fields"
            sx={{ display: 'flex', gap: 2, flexWrap: 'wrap', alignItems: 'flex-start' }}
          >
            {canEditFields && !ownsOutlet && (item === null || allowed.canEdit) ? (
              <CobraTextField
                select
                size="small"
                label="Outlet"
                value={draft.outletId}
                disabled={frozen}
                onChange={event => editor.change({ outletId: event.target.value })}
                slotProps={{
                  select: { native: true },
                  htmlInput: { 'data-testid': 'shell-outlet' },
                  // The empty choice has text, so the label must stay shrunk.
                  inputLabel: { shrink: true },
                }}
              >
                <option value="">Choose an outlet</option>
                {selectableOutlets.map(candidate => (
                  <option key={candidate.id} value={candidate.id}>{candidate.name}</option>
                ))}
              </CobraTextField>
            ) : (
              <Box sx={{ fontSize: 13 }} data-testid="shell-outlet-text">
                <strong>Outlet</strong> {item?.outlet.name ?? outlet?.name ?? ''}
              </Box>
            )}

            {canEditFields && !published ? (
              <CobraTextField
                size="small"
                type="number"
                label="Featured rank"
                value={rankText}
                disabled={frozen}
                onChange={event => {
                  const text = event.target.value
                  setRankText(text)
                  const parsed = parseRank(text)
                  // Only a valid rank reaches the draft; an invalid one is shown, not saved.
                  if (parsed.valid) editor.change({ featuredRank: parsed.rank })
                }}
                error={rankInvalid}
                helperText={rankInvalid
                  ? `${RANK_MESSAGE} Not applied.`
                  : 'Staff only. Featured items sort first (1 is first). Applies when it goes live.'}
                slotProps={{ htmlInput: { min: 1, 'data-testid': 'shell-featured-rank' } }}
              />
            ) : null}

            {published && canControl ? (
              <Box sx={{ display: 'flex', gap: 1, alignItems: 'flex-start' }}>
                <CobraTextField
                  size="small"
                  type="number"
                  label="Featured rank"
                  value={rankText}
                  onChange={event => setRankText(event.target.value)}
                  error={rankInvalid}
                  helperText={rankInvalid ? RANK_MESSAGE : 'Staff only. 1 is first.'}
                  slotProps={{ htmlInput: { min: 1, 'data-testid': 'shell-featured-rank' } }}
                />
                <ContentButton
                  label="Set rank"
                  ariaLabel="Set featured rank"
                  testId="feature-set"
                  disabled={busyAction || rankInvalid || rankNumber === null}
                  onClick={() => void setRank(rankNumber)}
                />
                {item?.featuredRank !== null ? (
                  <ContentButton
                    label="Unfeature"
                    testId="feature-clear"
                    disabled={busyAction}
                    onClick={() => void setRank(null)}
                  />
                ) : null}
              </Box>
            ) : null}

            {!canEditFields && item !== null ? (
              <Box sx={{ fontSize: 12, color: 'text.secondary' }} data-testid="shell-placement-text">
                {item.featuredRank !== null ? `Featured #${item.featuredRank}. ` : ''}
                {item.background ? 'Background content.' : ''}
              </Box>
            ) : null}

            {canEditFields ? (
              <Box>
                <Box component="label" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75, fontSize: 14 }}>
                  <input
                    type="checkbox"
                    checked={draft.background}
                    disabled={frozen}
                    onChange={event => editor.change({ background: event.target.checked })}
                    data-testid="shell-background"
                  />
                  Background content
                </Box>
                <Box sx={{ fontSize: 12, color: 'text.secondary' }}>
                  Staff only. Marks evergreen filler; participants never see this tag.
                  {published ? ' It is sent with your next revision.' : ''}
                </Box>
              </Box>
            ) : null}
          </Box>

          {/* The registered kind editor, or the disabled "No editor" row. */}
          {Editor ? (
            <ContentEditorBoundary resetKey={`${item?.id ?? 'new'}:${editor.draftEpoch}`}>
              <Editor
                kind={kind}
                mode={mode}
                draft={draft}
                item={item}
                outlet={outlet ?? null}
                draftEpoch={editor.draftEpoch}
                onChange={patch}
                onPayloadChange={(payload: JsonObject) => patch({ payload })}
                onOutletChange={(outletId: string) => editor.change({ outletId })}
                onSave={async () => { await editor.save() }}
                saveState={saveState}
                validation={validation}
                readOnly={frozen}
                ownsDeliveryOptions={ownsDelivery}
                newDraftStart={pendingZone === null
                  ? undefined
                  : { zone: pendingZone, settle: settleStart }}
              />
            </ContentEditorBoundary>
          ) : (
            <Box
              data-testid="no-editor-row"
              aria-disabled="true"
              sx={{ border: '1px dashed', borderColor: 'divider', borderRadius: '6px', p: 1.5, fontSize: 14, color: 'text.secondary' }}
            >
              No editor for this kind
              {item !== null ? '. You can still publish, schedule, retract, restore, delete or feature it.' : ''}
            </Box>
          )}

          {/* Actions: only a controller has any. */}
          {canControl ? (
            <Box
              role="group"
              aria-label="Content actions"
              data-testid="editor-actions"
              sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'center' }}
            >
              {canEditFields && !published ? (
                <ContentButton
                  icon={faFloppyDisk}
                  label="Save draft"
                  ariaLabel="Save draft"
                  testId="action-save"
                  disabled={frozen || blockedByRank}
                  onClick={() => void editor.save()}
                />
              ) : null}
              {canEditFields && !published ? (
                <Box component="kbd" data-testid="save-shortcut" sx={{ fontSize: 11, border: '1px solid', borderColor: 'divider', borderRadius: '4px', px: 0.75 }}>
                  {chord('S')}
                </Box>
              ) : null}
              <ContentButton
                icon={faEye}
                label="Preview"
                ariaLabel="Preview as participant"
                pressed={previewOpen}
                disabled={item === null}
                title={item === null ? 'Save the draft first to preview it' : undefined}
                testId="action-preview"
                onClick={() => setPreviewOpen(shown => !shown)}
              />
              {(item === null || allowed.canPublish) ? (
                <ContentButton
                  kind="primary"
                  icon={faBolt}
                  label={opening ? 'Checking…' : 'Publish now'}
                  testId="action-publish"
                  disabled={frozen || blockedByRank}
                  onClick={() => void open({ type: 'publish' })}
                />
              ) : null}
              {/* Schedule can be switched out in core/config/offeredFeatures (#936). Unschedule is
                  never switched out, so a scheduled item can always be taken back. */}
              {isScheduledPublishOffered() && (item === null || allowed.canSchedule) ? (
                <ContentButton
                  icon={faCalendarCheck}
                  label="Schedule"
                  testId="action-schedule"
                  disabled={frozen || blockedByRank}
                  onClick={() => void open({ type: 'schedule' })}
                />
              ) : null}
              {allowed.canUnschedule && item ? (
                <ContentButton
                  icon={faCalendarXmark}
                  label="Unschedule"
                  testId="action-unschedule"
                  disabled={busyAction}
                  onClick={() => void open({ type: 'unschedule' })}
                />
              ) : null}
              {allowed.canRevise && canEditFields ? (
                <ContentButton
                  kind="primary"
                  icon={faPenToSquare}
                  label="Revise"
                  ariaLabel="Revise published item"
                  testId="action-revise"
                  onClick={() => void open({ type: 'revise' })}
                />
              ) : null}
              {allowed.canRetract ? (
                <ContentButton
                  kind="danger"
                  icon={faBan}
                  label="Retract"
                  testId="action-retract"
                  onClick={() => void open({ type: 'retract' })}
                />
              ) : null}
              {allowed.canRestore ? (
                <ContentButton
                  icon={faRotateLeft}
                  label="Restore"
                  testId="action-restore"
                  onClick={() => void open({ type: 'restore' })}
                />
              ) : null}
              {attach && item && allowed.canAttachToInject ? (
                <ContentButton
                  icon={faListCheck}
                  label="Add to inject queue"
                  testId="action-attach"
                  onClick={() => void open({ type: 'attach' })}
                />
              ) : null}
              {item && allowed.canDelete ? (
                <ContentButton
                  kind="danger"
                  icon={faTrash}
                  label="Delete"
                  ariaLabel={`Delete ${item.headline}`}
                  testId="action-delete"
                  onClick={() => void open({ type: 'delete' })}
                />
              ) : null}
            </Box>
          ) : null}
        </Box>

        {previewOpen && item ? (
          <ContentPreviewPane
            itemId={item.id}
            version={item.version}
            onClose={() => setPreviewOpen(false)}
          />
        ) : null}
      </Box>

      {dialog?.type === 'publish' && dialogItem ? (
        <PublishDialog
          item={dialogItem}
          notice={staleNotice('publish')}
          blocked={staleBlocked}
          ownsDeliveryOptions={ownsDelivery}
          suggestedSeverity={suggestedSeverity}
          outletHandle={outletHandle}
          outletHandleLoading={personasLoading}
          onClose={close}
          onDone={afterPublish}
        />
      ) : null}
      {dialog?.type === 'schedule' && dialogItem ? (
        <ScheduleDialog
          item={dialogItem}
          notice={staleNotice('schedule')}
          blocked={staleBlocked}
          defaultScenarioTime={scheduleDefault}
          ownsDeliveryOptions={ownsDelivery}
          suggestedSeverity={suggestedSeverity}
          outletHandle={outletHandle}
          outletHandleLoading={personasLoading}
          onClose={close}
          onDone={scheduled => {
            editor.adopt(scheduled)
            close()
            onNotice(noticeWithWarnings(
              'Scheduled. It publishes at the scenario time you chose.',
              sideEffectWarningsOf(scheduled),
            ))
          }}
        />
      ) : null}
      {dialog?.type === 'revise' && item ? (
        <ReviseDialog
          item={item}
          draft={{ ...draft, version: item.version }}
          defaultTouchStamp={!isBackgroundOnlyChange(item, draft)}
          onClose={close}
          onDone={revised => {
            editor.adopt(revised)
            close()
            onNotice(noticeWithWarnings('Revision published.', sideEffectWarningsOf(revised)))
          }}
          onConflict={(current, messages) => {
            close()
            editor.reportConflict(current, messages)
          }}
        />
      ) : null}
      {dialog?.type === 'retract' && dialogItem ? (
        <RetractDialog
          item={dialogItem}
          notice={staleNotice('retract')}
          blocked={staleBlocked}
          onClose={close}
          onDone={retractedItem => {
            editor.adopt(retractedItem)
            close()
            onNotice(noticeWithWarnings(
              'Retracted. Participants now see a notice that it was retracted.',
              sideEffectWarningsOf(retractedItem),
            ))
          }}
        />
      ) : null}
      {dialog?.type === 'restore' && dialogItem ? (
        <SimpleConfirmDialog
          testId="restore-dialog"
          notice={staleNotice('restore')}
          blocked={staleBlocked}
          title="Restore retracted item"
          icon={faRotateLeft}
          confirmLabel="Restore"
          onClose={close}
          onConfirm={async () => {
            const restored = await actions.restore(dialogItem.id)
            editor.adopt(restored)
            close()
            onNotice(noticeWithWarnings('Restored. It is live for participants again.', sideEffectWarningsOf(restored)))
          }}
        >
          <strong>{dialogItem.headline}</strong> goes back in front of participants as soon as you
          confirm.
        </SimpleConfirmDialog>
      ) : null}
      {dialog?.type === 'delete' && item ? (
        <SimpleConfirmDialog
          testId="delete-dialog"
          title="Delete content"
          icon={faTrash}
          confirmLabel="Delete"
          destructive
          onClose={close}
          onConfirm={async () => {
            const warnings = await actions.remove(item.id)
            editor.discardPending() // the item is gone: nothing may be flushed on unmount
            onNotice(noticeWithWarnings(`Deleted "${item.headline}".`, warnings))
            onBack()
          }}
        >
          Delete <strong>{item.headline}</strong>? It leaves the list and is never shown to
          participants.
        </SimpleConfirmDialog>
      ) : null}
      {dialog?.type === 'unschedule' && item ? (
        <SimpleConfirmDialog
          testId="unschedule-dialog"
          title="Unschedule"
          icon={faCalendarXmark}
          confirmLabel="Unschedule"
          onClose={close}
          onConfirm={async () => {
            const unscheduled = await actions.unschedule(item.id)
            editor.adopt(unscheduled)
            close()
            onNotice(noticeWithWarnings('Unscheduled. It is a draft again.', sideEffectWarningsOf(unscheduled)))
          }}
        >
          <strong>{item.headline}</strong> stops being scheduled and goes back to a draft; it will
          not publish by itself. The server keeps the delivery options chosen at schedule time but
          this view does not show them, so choose the options you want again when you publish or
          schedule it.
        </SimpleConfirmDialog>
      ) : null}
      {dialog?.type === 'overwrite' && item ? (
        <SimpleConfirmDialog
          testId="overwrite-dialog"
          title="Overwrite with my version"
          icon={faFloppyDisk}
          confirmLabel="Overwrite"
          destructive
          onClose={close}
          onConfirm={async () => {
            await editor.overwrite()
            close()
          }}
        >
          {overwriteText(item.headline, conflict?.current?.status ?? null)}
        </SimpleConfirmDialog>
      ) : null}
      {inDataRouter ? (
        <NavigationGuard
          active={atRisk}
          flush={guardFlush}
          why={guardWhy}
          onDiscard={editor.discardPending}
        />
      ) : null}
      {dialog?.type === 'discard' ? (
        <SimpleConfirmDialog
          testId="discard-dialog"
          title="Leave without saving?"
          icon={faTrash}
          confirmLabel="Discard changes"
          destructive
          onClose={close}
          onConfirm={async () => {
            editor.discardPending()
            close()
            onBack()
          }}
        >
          {dialog.why} Leaving now discards them.
        </SimpleConfirmDialog>
      ) : null}
      {dialog?.type === 'attach' && item && attach ? (
        <AttachToInjectDialog
          item={item}
          attach={attach}
          onClose={close}
          onDone={() => {
            close()
            onNotice('Added to the inject queue.')
          }}
        />
      ) : null}
    </Box>
  )
}
