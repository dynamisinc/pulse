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
 *   the editor     `<Editor draft onChange ... />`, or the disabled "No editor for this kind" row;
 *   actions        per status: Save draft · Publish now · Schedule · Unschedule · Revise · Retract ·
 *                  Restore · Delete · Add to inject queue (only once story 16 registers its handler);
 *   preview        "Preview as participant" beside the editor (`ContentPreviewPane`).
 *
 * NOTHING PUBLISHES ON A SAVE: autosave and "Save draft" only create / update a draft. Publishing is
 * its own dialog (`PublishDialog`), each destructive action its own single confirmation.
 *
 * KEYBOARD. Ctrl/Cmd+S saves the draft (hint shown next to the button). Every action is a real
 * button, so it is reachable without the chord.
 */

import { useState, useSyncExternalStore, type KeyboardEvent } from 'react'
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
import { ContentButton } from './ContentButton'
import { ContentPreviewPane } from './ContentPreviewPane'
import { ContentStatusChip } from './ContentStatusChip'
import { KIND_CHANNEL, KIND_LABELS, actionsFor, isEngineDraft } from './contentVocabulary'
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
import { SimpleConfirmDialog } from './SimpleConfirmDialog'
import { useContentActions } from './useContentData'
import { useDraftEditor } from './useDraftEditor'
import type { ContentPublishResponse, StaffOutletDto } from './types'

export interface ContentEditorViewProps {
  readonly kind: ContentKind
  /** The saved item, or `null` for a new draft. */
  readonly initialItem: ChannelContentStaffDto | null
  readonly outlets: readonly StaffOutletDto[]
  /** A controller: the only role that may change anything. */
  readonly canControl: boolean
  /** Opens the preview straight away (the run sheet's Preview link, the row's Preview button). */
  readonly startWithPreview?: boolean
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

type DialogState =
  | { readonly type: 'publish' }
  | { readonly type: 'schedule' }
  | { readonly type: 'revise' }
  | { readonly type: 'retract' }
  | { readonly type: 'restore' }
  | { readonly type: 'delete' }
  | { readonly type: 'attach' }
  | null

export function ContentEditorView({
  kind,
  initialItem,
  outlets,
  canControl,
  startWithPreview = false,
  onBack,
  onNotice,
}: ContentEditorViewProps) {
  const channelOutlets = outlets.filter(outlet => outlet.channelId === KIND_CHANNEL[kind])
  const editor = useDraftEditor({ kind, initialItem, defaultOutletId: channelOutlets[0]?.id ?? '' })
  const { mode, draft, item, saveState, validation, conflict } = editor
  const actions = useContentActions()
  const attach = useContentInjectAttach()
  const { chord } = usePlatformModifier()
  const { personas } = useStaffPersonas()
  const [dialog, setDialog] = useState<DialogState>(null)
  const [previewOpen, setPreviewOpen] = useState(startWithPreview)
  const [busyAction, setBusyAction] = useState(false)
  const [actionErrors, setActionErrors] = useState<readonly string[]>([])
  const [rankText, setRankText] = useState(() => (initialItem?.featuredRank ?? '').toString())

  // Re-render when a channel registers its editor after this view mounted.
  useSyncExternalStore(subscribeContentKindEditors, contentKindEditorsVersion, contentKindEditorsVersion)
  const registered = getContentKindEditor(kind)
  const Editor = registered?.component
  const ownsDelivery = registered?.ownsDeliveryOptions === true

  const status = item?.status ?? 'draft'
  const allowed = actionsFor(status)
  const published = status === 'published'
  const retracted = status === 'retracted'
  const readOnly = !canControl || retracted
  const outlet = outlets.find(candidate => candidate.id === (item?.outlet.id ?? draft.outletId))
  const outletHandle = outlet?.pairedPersonaId
    ? personas.find(persona => persona.id === outlet.pairedPersonaId)?.handle ?? null
    : null
  const suggestedSeverity = item ? registered?.suggestAlert?.(item)?.severity ?? null : null
  const engineDraft = item ? isEngineDraft(item) : false

  const patch = (change: Partial<ContentEditableFields>): void => editor.change(change)

  /** Saves any pending draft first (publishing / scheduling act on the SAVED item). */
  const ensureSaved = async (): Promise<boolean> => {
    if (item !== null && (saveState === 'saved' || saveState === 'idle')) return true
    return editor.save()
  }

  const open = async (next: NonNullable<DialogState>): Promise<void> => {
    setActionErrors([])
    if (next.type === 'publish' || next.type === 'schedule' || next.type === 'attach') {
      if (!(await ensureSaved())) return
    }
    setDialog(next)
  }

  const close = (): void => setDialog(null)

  const afterPublish = (result: ContentPublishResponse): void => {
    editor.adopt(result.item)
    setDialog(null)
    onNotice(result.sideEffectWarnings.length > 0
      ? `Published. ${result.sideEffectWarnings.join(' ')}`
      : 'Published.')
  }

  const run = async (work: () => Promise<ChannelContentStaffDto>, notice: string): Promise<void> => {
    setBusyAction(true)
    setActionErrors([])
    try {
      editor.adopt(await work())
      onNotice(notice)
    } catch (error) {
      setActionErrors(errorMessages(error))
    } finally {
      setBusyAction(false)
    }
  }

  const setRank = async (rank: number | null): Promise<void> => {
    if (item === null) return
    await run(() => actions.feature(item.id, rank), rank === null ? 'Removed from featured.' : `Featured at rank ${rank}.`)
    if (rank === null) setRankText('')
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault()
      if (!readOnly && mode !== 'revise') void editor.save()
    }
  }

  const rankNumber = rankText.trim() === '' ? null : Number(rankText)
  const rankInvalid = rankNumber !== null && (!Number.isInteger(rankNumber) || rankNumber < 1)

  return (
    <Box
      data-testid="content-editor-view"
      data-mode={mode}
      onKeyDown={onKeyDown}
      sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}
    >
      {/* Header */}
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, flexWrap: 'wrap' }}>
        <ContentButton icon={faArrowLeft} label="Back to list" testId="editor-back" onClick={onBack} />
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
        {!readOnly ? (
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

      {conflict ? (
        <Box
          role="alert"
          data-testid="conflict-banner"
          sx={{ border: '1px solid', borderColor: 'divider', borderRadius: '6px', p: 1.25, display: 'flex', gap: 1.5, alignItems: 'center', flexWrap: 'wrap' }}
        >
          <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" />
          <Box sx={{ flex: '1 1 240px', fontSize: 13 }}>
            {conflict.messages.join(' ')} Reloading shows the latest version and discards your unsaved changes.
          </Box>
          <ContentButton
            kind="primary"
            icon={faRotateRight}
            label="Reload latest version"
            testId="conflict-reload"
            onClick={() => void editor.reload()}
          />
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
        <Box role="alert" data-testid="action-errors" sx={{ display: 'flex', gap: 1, fontSize: 13 }}>
          <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" style={{ marginTop: 3, color: '#c11b17' }} />
          <Box component="ul" sx={{ m: 0, pl: 0, listStyle: 'none' }}>
            {actionErrors.map(message => <li key={message}>{message}</li>)}
          </Box>
        </Box>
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
            {item === null || allowed.canEdit ? (
              <CobraTextField
                select
                size="small"
                label="Outlet"
                value={draft.outletId}
                disabled={readOnly}
                onChange={event => editor.change({ outletId: event.target.value })}
                slotProps={{ select: { native: true }, htmlInput: { 'data-testid': 'shell-outlet' } }}
              >
                <option value="">Choose an outlet</option>
                {channelOutlets.map(candidate => <option key={candidate.id} value={candidate.id}>{candidate.name}</option>)}
              </CobraTextField>
            ) : (
              <Box sx={{ fontSize: 13 }} data-testid="shell-outlet-text">
                <strong>Outlet</strong> {item.outlet.name}
              </Box>
            )}

            {!retracted && !readOnly && !published ? (
              <CobraTextField
                size="small"
                type="number"
                label="Featured rank"
                value={draft.featuredRank === null ? '' : String(draft.featuredRank)}
                onChange={event => {
                  const text = event.target.value
                  editor.change({ featuredRank: text.trim() === '' ? null : Number(text) })
                }}
                helperText="Staff only. Featured items sort first (1 is first). Applies when it goes live."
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
                  helperText={rankInvalid ? 'Rank must be a whole number, 1 or more.' : 'Staff only. 1 is first.'}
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

            {!retracted && canControl ? (
              <Box>
                <Box component="label" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75, fontSize: 14 }}>
                  <input
                    type="checkbox"
                    checked={draft.background}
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
            <Editor
              kind={kind}
              mode={mode}
              draft={draft}
              item={item}
              onChange={patch}
              onPayloadChange={(payload: JsonObject) => patch({ payload })}
              onSave={async () => { await editor.save() }}
              saveState={saveState}
              validation={validation}
              readOnly={readOnly}
              ownsDeliveryOptions={ownsDelivery}
            />
          ) : (
            <Box
              data-testid="no-editor-row"
              aria-disabled="true"
              sx={{ border: '1px dashed', borderColor: 'divider', borderRadius: '6px', p: 1.5, fontSize: 14, color: 'text.secondary' }}
            >
              No editor for this kind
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
              {!retracted && !published ? (
                <ContentButton
                  icon={faFloppyDisk}
                  label="Save draft"
                  ariaLabel="Save draft"
                  testId="action-save"
                  onClick={() => void editor.save()}
                />
              ) : null}
              {!retracted && !published ? (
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
                  label="Publish now"
                  testId="action-publish"
                  disabled={!Editor}
                  onClick={() => void open({ type: 'publish' })}
                />
              ) : null}
              {(item === null || allowed.canSchedule) ? (
                <ContentButton
                  icon={faCalendarCheck}
                  label="Schedule"
                  testId="action-schedule"
                  disabled={!Editor}
                  onClick={() => void open({ type: 'schedule' })}
                />
              ) : null}
              {allowed.canUnschedule && item ? (
                <ContentButton
                  icon={faCalendarXmark}
                  label="Unschedule"
                  testId="action-unschedule"
                  disabled={busyAction}
                  onClick={() => void run(() => actions.unschedule(item.id), 'Unscheduled. It is a draft again.')}
                />
              ) : null}
              {allowed.canRevise ? (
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
          <ContentPreviewPane itemId={item.id} version={item.version} onClose={() => setPreviewOpen(false)} />
        ) : null}
      </Box>

      {dialog?.type === 'publish' && item ? (
        <PublishDialog
          item={item}
          ownsDeliveryOptions={ownsDelivery}
          suggestedSeverity={suggestedSeverity}
          outletHandle={outletHandle}
          onClose={close}
          onDone={afterPublish}
        />
      ) : null}
      {dialog?.type === 'schedule' && item ? (
        <ScheduleDialog
          item={item}
          ownsDeliveryOptions={ownsDelivery}
          suggestedSeverity={suggestedSeverity}
          outletHandle={outletHandle}
          onClose={close}
          onDone={scheduled => {
            editor.adopt(scheduled)
            setDialog(null)
            onNotice('Scheduled. It publishes at the scenario time you chose.')
          }}
        />
      ) : null}
      {dialog?.type === 'revise' && item ? (
        <ReviseDialog
          item={item}
          draft={{ ...draft, version: item.version }}
          onClose={close}
          onDone={revised => {
            editor.adopt(revised)
            setDialog(null)
            onNotice('Revision published.')
          }}
          onConflict={(current, messages) => {
            setDialog(null)
            editor.reportConflict(current, messages)
          }}
        />
      ) : null}
      {dialog?.type === 'retract' && item ? (
        <RetractDialog
          item={item}
          onClose={close}
          onDone={retractedItem => {
            editor.adopt(retractedItem)
            setDialog(null)
            onNotice('Retracted. Participants now see a notice that it was retracted.')
          }}
        />
      ) : null}
      {dialog?.type === 'restore' && item ? (
        <SimpleConfirmDialog
          testId="restore-dialog"
          title="Restore retracted item"
          icon={faRotateLeft}
          confirmLabel="Restore"
          onClose={close}
          onConfirm={async () => {
            editor.adopt(await actions.restore(item.id))
            setDialog(null)
            onNotice('Restored. It is live for participants again.')
          }}
        >
          <strong>{item.headline}</strong> goes back in front of participants as soon as you confirm.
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
            await actions.remove(item.id)
            onNotice(`Deleted "${item.headline}".`)
            onBack()
          }}
        >
          Delete <strong>{item.headline}</strong>? It leaves the list and is never shown to participants.
        </SimpleConfirmDialog>
      ) : null}
      {dialog?.type === 'attach' && item && attach ? (
        <AttachToInjectDialog
          item={item}
          attach={attach}
          onClose={close}
          onDone={() => {
            setDialog(null)
            onNotice('Added to the inject queue.')
          }}
        />
      ) : null}
    </Box>
  )
}
