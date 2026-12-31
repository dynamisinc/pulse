/**
 * features/controller/personaEdit/PersonaCreateDialog.tsx
 * ---------------------------------------------------------------------------
 * The persona CREATE dialog (persona-management story 03 + persona-operation story 05, #55;
 * COR-022, NFR-001, NFR-004, SOC-052). STAFF world — a COBRA dialog exactly like
 * `PersonaEditDialog` (same fields' look, same keyboard/focus rules, same `ImageChooser`): COBRA
 * buttons and text fields from `@/theme/styledComponents`, FontAwesome icons, MUI 9 `sx`-only,
 * nothing participant-styled.
 *
 * Built for speed (story 05: a controller adds a persona in well under 60 s, mid-exercise):
 *   - DISPLAY NAME (autofocus, required) -> HANDLE (shown with an `@` prefix; a pasted leading `@`
 *     is stripped; 1-30 of A-Z a-z 0-9 _) -> TYPE (a deliberate pick) -> the rest is optional;
 *   - AUDIENCE SIZE defaults from the type (`PERSONA_TYPE_OPTIONS`); changing the type re-defaults
 *     it only while the user has not touched the select (`CreatePersonaDraft.audienceBand` is
 *     `null` until then);
 *   - VERIFIED is a plain checkbox with its effect said in words. Unlike Edit it does NOT ask a
 *     confirmation: here it is part of a form the controller is deliberately filling in and
 *     submits with an explicit Create, so a second dialog would only slow the fast path;
 *   - AVATAR is optional (upload or library); without one the persona shows its initials.
 * `kind` is derived by the server from the type and never asked. Location stays in Edit.
 *
 * ## Start from a template (persona-management story 01, #53)
 * A searchable select of the organization's ACTIVE library templates (`usePersonaLibrary`, the
 * staff read; archived templates are not offered) sits at the top. Choosing one PRE-FILLS every
 * field (name, handle, type, audience, verified, bio, voice notes, backstory; `draftFromTemplate`)
 * and the request sends its `templateId`. The persona is a SNAPSHOT: what the form holds when you
 * press Create is what is stored, and later template edits never change it. Bio, VOICE NOTES and
 * backstory are also plain optional fields here (voice notes drive how the persona is voiced; a
 * chosen template's notes pre-fill it). If the template list cannot load, the picker says so
 * and the form works without it.
 *
 * ## Errors (keyboard-accessible)
 * Create is NOT disabled by an invalid form (a disabled button tells a keyboard user nothing):
 * pressing it with problems shows every inline problem (icon + words, never colour alone) and
 * moves focus to the first invalid field. A server 400/409 sentence appears VERBATIM in a
 * `role="alert"` banner; for a 409 (handle taken) focus returns to the Handle field, otherwise
 * to Create. Dismissal mirrors Edit: Esc on a clean form closes, with work in it asks "Discard
 * your changes?"; a backdrop click never discards; ⌘K / Ctrl+K is swallowed so the console's
 * palette cannot open behind the modal (`consoleChords`); Enter on the checkbox never submits.
 *
 * ## Content security (NFR-004)
 * Name and handle are sent as typed and sanitized/validated by the SERVER (the trust boundary);
 * every value is rendered back as React text. Lengths are counted, never cut (no slicing).
 *
 * Mounted only while `open`, so each opening starts empty with no stale error. On success the
 * hook has already refreshed the persona lists, selected the persona (console) and emitted the
 * one `steering_action`; the dialog calls `onCreated(persona)` and closes.
 */

import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type InputHTMLAttributes,
  type KeyboardEvent,
} from 'react'
import {
  Autocomplete,
  Box,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  FormHelperText,
  Stack,
  Typography,
} from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faCircleCheck,
  faCircleInfo,
  faCircleXmark,
  faTriangleExclamation,
  faUserPlus,
} from '@fortawesome/free-solid-svg-icons'
import { useMediaUpload } from '@/core/media'
import type { PersonaLibraryTemplate, PersonaType, StaffPersona } from '@/features/personas'
import { usePersonaLibrary } from '@/features/personaLibrary/hooks/usePersonaLibrary'
import CobraStyles from '@/theme/CobraStyles'
import { CobraLinkButton, CobraPrimaryButton, CobraTextField } from '@/theme/styledComponents'
import { swallowConsoleChord } from './consoleChords'
import { DiscardChangesDialog } from './DiscardChangesDialog'
import { HANDLE_MAX, normalizeHandle } from './handleRule'
import { ImageChooser } from './ImageChooser'
import {
  AUDIENCE_BAND_OPTIONS,
  DISPLAY_NAME_MAX,
  PERSONA_TYPE_OPTIONS,
  buildCreateBody,
  draftFromTemplate,
  effectiveAudienceBand,
  emptyCreateDraft,
  typeOption,
  validateCreateDraft,
  type CreatePersonaDraft,
} from './personaCreateForm'
import { BACKSTORY_MAX, BIO_MAX, VOICE_NOTES_MAX, countedLength } from './personaEditForm'
import { initialsForDisplayName } from './personaEditMock'
import { MUTED_TEXT, STAFF_FIELD_SX } from './personaEditStyles'
import { usePersonaCreate } from './usePersonaCreate'
import type { ImageChoice } from './types'

export interface PersonaCreateDialogProps {
  readonly open: boolean
  /** Close without creating — Cancel, Esc, or after a success. */
  readonly onClose: () => void
  /** Called once with the new persona after the server accepted it, before `onClose`. */
  readonly onCreated: (created: StaffPersona) => void
}

function Problem({ message }: { message: string }) {
  return (
    <Stack
      direction="row"
      component="span"
      sx={{ alignItems: 'flex-start', gap: 0.75, color: 'notifications.errorText' }}
    >
      <Box component="span" sx={{ mt: '2px' }}>
        <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden />
      </Box>
      <Box component="span">{message}</Box>
    </Stack>
  )
}

interface PersonaCreateFormProps {
  readonly onClose: () => void
  readonly onCreated: (created: StaffPersona) => void
}

function PersonaCreateForm({ onClose, onCreated }: PersonaCreateFormProps) {
  const titleId = useId()
  const hintId = useId()
  const verifiedHelpId = useId()
  const nameRef = useRef<HTMLInputElement>(null)
  const handleRef = useRef<HTMLInputElement>(null)
  const typeRef = useRef<HTMLSelectElement>(null)
  const bioRef = useRef<HTMLTextAreaElement>(null)
  const voiceRef = useRef<HTMLTextAreaElement>(null)
  const backstoryRef = useRef<HTMLTextAreaElement>(null)
  const createButtonRef = useRef<HTMLButtonElement>(null)

  const [draft, setDraft] = useState<CreatePersonaDraft>(emptyCreateDraft)
  // A required field's problem shows once it was left (blur) or a Create was attempted.
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set())
  const [attempted, setAttempted] = useState(false)
  const [confirmingDiscard, setConfirmingDiscard] = useState(false)
  const avatarUpload = useMediaUpload()
  const { create, creating, error, errorKind, clearError } = usePersonaCreate()
  const library = usePersonaLibrary()
  const activeTemplates = library.templates.filter(template => !template.archived)

  const problems = validateCreateDraft(draft)
  const show = (field: 'displayName' | 'handle' | 'personaType') =>
    attempted || touched.has(field) ? problems[field] : undefined
  const touch = (field: string) => setTouched(previous => new Set(previous).add(field))

  const uploading = avatarUpload.state === 'uploading'
  const band = effectiveAudienceBand(draft)
  const dirty =
    draft.displayName !== '' || draft.handle !== '' || draft.personaType !== ''
    || draft.audienceBand !== null || draft.verified || draft.avatar.mode !== 'keep'
    || draft.templateId !== null || draft.bio !== '' || draft.voiceNotes !== ''
    || draft.backstory !== ''

  // After a FAILED create focus goes somewhere useful: the Handle for a 409 (the fix), else the
  // Create button (retry is one keypress). Not on success: the dialog closes.
  const wasCreatingRef = useRef(false)
  useLayoutEffect(() => {
    if (wasCreatingRef.current && !creating && error !== undefined) {
      if (errorKind === 'conflict') handleRef.current?.focus()
      else createButtonRef.current?.focus()
    }
    wasCreatingRef.current = creating
  }, [creating, error, errorKind])

  // Editing anything clears a server error: the field must not keep reading `aria-invalid`
  // (or showing a reason) for a value the user has already changed.
  const set = (patch: Partial<CreatePersonaDraft>) => {
    if (error !== undefined) clearError()
    setDraft(previous => ({ ...previous, ...patch }))
  }

  const submit = async () => {
    if (creating || uploading) return
    setAttempted(true)
    if (problems.displayName !== undefined) return void nameRef.current?.focus()
    if (problems.handle !== undefined) return void handleRef.current?.focus()
    if (problems.personaType !== undefined) return void typeRef.current?.focus()
    // Only the optional long-text fields can be left invalid: focus the first.
    if (problems.bio !== undefined) return void bioRef.current?.focus()
    if (problems.voiceNotes !== undefined) return void voiceRef.current?.focus()
    if (problems.backstory !== undefined) return void backstoryRef.current?.focus()
    const body = buildCreateBody(draft)
    if (body === undefined) return
    const created = await create(body)
    if (created === undefined) return
    onCreated(created)
    onClose()
  }

  const handleSubmit = (event: FormEvent<HTMLElement>) => {
    event.preventDefault()
    void submit()
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!event.currentTarget.contains(event.target as Node)) return
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      void submit()
      return
    }
    // Enter on a checkbox / radio would implicitly submit the form (see PersonaEditDialog).
    if (
      event.key === 'Enter'
      && !event.altKey
      && event.target instanceof HTMLInputElement
      && (event.target.type === 'radio' || event.target.type === 'checkbox')
    ) {
      event.preventDefault()
    }
  }

  const hasUnsavedWork = dirty || uploading
  const dismiss = (_event: object, reason: 'backdropClick' | 'escapeKeyDown') => {
    if (creating) return
    if (!hasUnsavedWork) {
      onClose()
      return
    }
    if (reason === 'escapeKeyDown') setConfirmingDiscard(true)
  }

  const readOnly = creating ? { readOnly: true } : {}
  const shownHandle = normalizeHandle(draft.handle)
  const nameProblem = show('displayName')
  const handleProblemText = show('handle')
  const typeProblem = show('personaType')
  const chosenType = typeOption(draft.personaType)
  const handleConflict = errorKind === 'conflict' && error !== undefined

  const paperAsForm: object = {
    component: 'form',
    noValidate: true,
    'aria-busy': creating,
    onSubmit: handleSubmit,
    onKeyDown: handleKeyDown,
  }

  return (
    <>
      <Dialog
        open
        onClose={dismiss}
        onKeyDown={event => {
          swallowConsoleChord(event)
        }}
        maxWidth="sm"
        fullWidth
        scroll="paper"
        transitionDuration={0}
        aria-labelledby={titleId}
        slotProps={{ paper: paperAsForm }}
      >
        <DialogTitle id={titleId} sx={{ fontSize: 18, fontWeight: 700, pb: 0.5 }}>
          New persona
        </DialogTitle>
        <DialogContent dividers sx={{ padding: CobraStyles.Padding.DialogContent }}>
          <Stack sx={{ gap: CobraStyles.Spacing.FormFields }}>
            <Stack direction="row" sx={{ gap: 1, alignItems: 'flex-start' }}>
              <Box component="span" sx={{ mt: '3px' }}>
                <FontAwesomeIcon icon={faCircleInfo} aria-hidden />
              </Box>
              <Typography variant="body2">
                The persona exists for participants as soon as you create it. Only staff post as
                it, unless someone turns on <strong>Include in AI cast</strong> for it.
              </Typography>
            </Stack>

            <Autocomplete<PersonaLibraryTemplate>
              options={activeTemplates}
              value={activeTemplates.find(template => template.id === draft.templateId) ?? null}
              disabled={creating}
              getOptionLabel={template => `${template.displayName} (@${template.handle})`}
              isOptionEqualToValue={(option, value) => option.id === value.id}
              onChange={(_event, template) => {
                if (error !== undefined) clearError()
                setDraft(previous =>
                  template === null
                    ? { ...previous, templateId: null }
                    : draftFromTemplate(previous, template))
              }}
              noOptionsText={
                library.error !== undefined && library.error !== null
                  ? 'The template library could not be loaded.'
                  : library.loading ? 'Loading templates…' : 'No active templates match.'
              }
              renderInput={params => (
                <CobraTextField
                  {...params}
                  label="Start from a template"
                  size="small"
                  sx={STAFF_FIELD_SX}
                  helperText={
                    draft.templateId !== null
                      ? 'Fields below were copied from the template. Change anything: only what you '
                        + 'create is stored.'
                      : 'Optional. Search your organization\'s library; it pre-fills every field below.'
                  }
                />
              )}
            />

            <CobraTextField
              label="Display name"
              size="small"
              sx={STAFF_FIELD_SX}
              fullWidth
              required
              autoFocus
              value={draft.displayName}
              onChange={event => set({ displayName: event.target.value })}
              onBlur={() => touch('displayName')}
              error={nameProblem !== undefined}
              helperText={
                nameProblem !== undefined
                  ? <Problem message={nameProblem} />
                  : `Shown on the account's posts and profile (${countedLength(draft.displayName)}/${DISPLAY_NAME_MAX}).`
              }
              slotProps={{
                input: readOnly,
                htmlInput: {
                  ref: nameRef,
                  'data-testid': 'persona-create-display-name',
                  'aria-invalid': nameProblem !== undefined,
                },
              }}
            />

            <CobraTextField
              label="Handle"
              size="small"
              sx={STAFF_FIELD_SX}
              fullWidth
              required
              autoComplete="off"
              value={draft.handle}
              onChange={event => set({ handle: event.target.value })}
              onBlur={() => touch('handle')}
              error={handleProblemText !== undefined || handleConflict}
              helperText={
                handleProblemText !== undefined
                  ? <Problem message={handleProblemText} />
                  : handleConflict && error !== undefined
                    // The server's sentence, as the field's own helper text (linked to the input
                    // by MUI's aria-describedby), so a screen reader hears WHY with the field.
                    ? <Problem message={error} />
                    : `Letters, numbers and underscores, up to ${HANDLE_MAX}. `
                      + 'Unique in this exercise. You can fix it until the persona is first used.'
              }
              slotProps={{
                input: {
                  ...readOnly,
                  startAdornment: (
                    <Box component="span" aria-hidden sx={{ mr: 0.5, color: MUTED_TEXT }}>@</Box>
                  ),
                },
                htmlInput: {
                  ref: handleRef,
                  'data-testid': 'persona-create-handle',
                  'aria-invalid': handleProblemText !== undefined || handleConflict,
                  // The shown prefix is decoration; the accessible name stays "Handle".
                  spellCheck: false,
                },
              }}
            />
            <Typography variant="caption" data-testid="persona-create-handle-preview" sx={{ mt: -1.5, color: MUTED_TEXT }}>
              {shownHandle === '' ? 'Participants will see the handle here.' : `Participants will see @${shownHandle}`}
            </Typography>

            <CobraTextField
              label="Persona type"
              select
              required
              size="small"
              sx={STAFF_FIELD_SX}
              fullWidth
              disabled={creating}
              value={draft.personaType}
              onChange={event => set({ personaType: event.target.value as PersonaType | '' })}
              onBlur={() => touch('personaType')}
              error={typeProblem !== undefined}
              helperText={
                typeProblem !== undefined
                  ? <Problem message={typeProblem} />
                  : chosenType !== undefined
                    ? `A ${chosenType.kind === 'org' ? 'organization' : 'person'}. Sets the default audience size.`
                    : 'Choose what kind of account this is.'
              }
              slotProps={{
                inputLabel: { shrink: true },
                select: { native: true },
                htmlInput: {
                  ref: typeRef,
                  'data-testid': 'persona-create-type',
                  'aria-invalid': typeProblem !== undefined,
                },
              }}
            >
              <option value="">Choose a type…</option>
              {PERSONA_TYPE_OPTIONS.map(option => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </CobraTextField>

            <CobraTextField
              label="Audience size"
              select
              size="small"
              sx={STAFF_FIELD_SX}
              fullWidth
              disabled={creating}
              value={band}
              onChange={event => {
                const chosen = event.target.value
                const next = AUDIENCE_BAND_OPTIONS.find(option => option.value === chosen)
                set({ audienceBand: next?.value ?? null })
              }}
              helperText="How big the account's following reads. Defaults from the type."
              slotProps={{
                inputLabel: { shrink: true },
                select: { native: true },
                htmlInput: { 'data-testid': 'persona-create-band' },
              }}
            >
              {band === '' ? <option value="">Set by the type</option> : null}
              {AUDIENCE_BAND_OPTIONS.map(option => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </CobraTextField>

            <Box>
              <FormControlLabel
                control={
                  <Checkbox
                    checked={draft.verified}
                    disabled={creating}
                    onChange={event => set({ verified: event.target.checked })}
                    slotProps={{
                      input: {
                        'aria-describedby': verifiedHelpId,
                        'data-testid': 'persona-create-verified',
                      } as InputHTMLAttributes<HTMLInputElement>,
                    }}
                  />
                }
                label="Verified"
              />
              <FormHelperText id={verifiedHelpId} sx={{ mt: 0, ml: 4, color: MUTED_TEXT }}>
                Changes the trust mark participants see
              </FormHelperText>
              <Stack
                direction="row"
                data-testid="persona-create-verified-state"
                sx={{ gap: 0.75, alignItems: 'center', ml: 4, mt: 0.5 }}
              >
                <FontAwesomeIcon
                  icon={draft.verified ? faCircleCheck : faCircleXmark}
                  aria-hidden
                />
                <Typography variant="body2">
                  {draft.verified
                    ? 'Participants will see the verified seal on this account.'
                    : 'Participants will see no verified seal on this account.'}
                </Typography>
              </Stack>
            </Box>

            <CobraTextField
              label="Bio (optional)"
              size="small"
              sx={STAFF_FIELD_SX}
              fullWidth
              multiline
              minRows={2}
              maxRows={6}
              value={draft.bio}
              onChange={event => set({ bio: event.target.value })}
              error={problems.bio !== undefined}
              helperText={
                problems.bio !== undefined
                  ? <Problem message={problems.bio} />
                  : `Shown on the profile (${countedLength(draft.bio)}/${BIO_MAX}).`
              }
              slotProps={{ input: readOnly, htmlInput: { ref: bioRef, 'data-testid': 'persona-create-bio' } }}
            />

            <CobraTextField
              label="Voice notes (optional)"
              size="small"
              sx={STAFF_FIELD_SX}
              fullWidth
              multiline
              minRows={4}
              maxRows={12}
              value={draft.voiceNotes}
              onChange={event => set({ voiceNotes: event.target.value })}
              error={problems.voiceNotes !== undefined}
              helperText={
                problems.voiceNotes !== undefined
                  ? <Problem message={problems.voiceNotes} />
                  : `How this account sounds, so every controller writes in the same voice. Needed before you can save the persona to the library (${countedLength(draft.voiceNotes)}/${VOICE_NOTES_MAX}).`
              }
              slotProps={{ input: readOnly, htmlInput: { ref: voiceRef, 'data-testid': 'persona-create-voice-notes' } }}
            />

            <CobraTextField
              label="Backstory (optional)"
              size="small"
              sx={STAFF_FIELD_SX}
              fullWidth
              multiline
              minRows={2}
              maxRows={8}
              value={draft.backstory}
              onChange={event => set({ backstory: event.target.value })}
              error={problems.backstory !== undefined}
              helperText={
                problems.backstory !== undefined
                  ? <Problem message={problems.backstory} />
                  : `Staff-only history (${countedLength(draft.backstory)}/${BACKSTORY_MAX}).`
              }
              slotProps={{ input: readOnly, htmlInput: { ref: backstoryRef, 'data-testid': 'persona-create-backstory' } }}
            />

            <ImageChooser
              slot="avatar"
              handle={shownHandle === '' ? 'new persona' : shownHandle}
              initials={initialsForDisplayName(draft.displayName)}
              currentUrl={undefined}
              choice={draft.avatar}
              onChoose={(avatar: ImageChoice) => set({ avatar })}
              upload={avatarUpload}
              creating
              {...(draft.personaType !== '' ? { personaType: draft.personaType } : {})}
            />

            <Box role="alert" data-testid="persona-create-error">
              {error !== undefined ? (
                <Stack
                  direction="row"
                  sx={{
                    alignItems: 'flex-start',
                    gap: 1,
                    padding: '10px 12px',
                    border: '1px solid',
                    borderColor: 'notifications.errorText',
                    borderRadius: 1,
                    color: 'notifications.errorText',
                  }}
                >
                  <Box component="span" sx={{ mt: '2px' }}>
                    <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden />
                  </Box>
                  <Typography variant="body2">
                    <strong>Not created.</strong>{' '}
                    <span data-testid="persona-create-error-text">{error}</span>
                  </Typography>
                </Stack>
              ) : null}
            </Box>
          </Stack>
        </DialogContent>
        <DialogActions
          sx={{ padding: CobraStyles.Padding.DialogContent, gap: 1, alignItems: 'center' }}
        >
          <Typography
            id={hintId}
            variant="body2"
            data-testid="persona-create-hint"
            sx={{ flex: 1, color: MUTED_TEXT }}
          >
            {creating ? 'Creating…' : uploading ? 'Waiting for the image upload to finish.' : ''}
          </Typography>
          {/* Cancel goes through the same guard as Esc: work in the form asks first. */}
          <CobraLinkButton
            disabled={creating}
            onClick={() => (hasUnsavedWork ? setConfirmingDiscard(true) : onClose())}
          >
            Cancel
          </CobraLinkButton>
          <CobraPrimaryButton
            ref={createButtonRef}
            type="submit"
            disabled={creating || uploading}
            aria-describedby={hintId}
            startIcon={<FontAwesomeIcon icon={faUserPlus} />}
          >
            {creating ? 'Creating…' : 'Create persona'}
          </CobraPrimaryButton>
        </DialogActions>
      </Dialog>
      <DiscardChangesDialog
        open={confirmingDiscard}
        handle={shownHandle}
        subject="the new persona"
        onKeepEditing={() => setConfirmingDiscard(false)}
        onDiscard={() => {
          setConfirmingDiscard(false)
          onClose()
        }}
      />
    </>
  )
}

/** The persona create dialog. See the module header. */
export function PersonaCreateDialog({ open, onClose, onCreated }: PersonaCreateDialogProps) {
  return open ? <PersonaCreateForm onClose={onClose} onCreated={onCreated} /> : null
}
