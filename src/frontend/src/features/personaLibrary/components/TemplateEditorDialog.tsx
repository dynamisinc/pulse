/**
 * features/personaLibrary/components/TemplateEditorDialog.tsx
 * ---------------------------------------------------------------------------
 * The create / edit dialog of one persona TEMPLATE (persona-management story 01, #53; COR-020,
 * NFR-001, NFR-004). STAFF world: a COBRA dialog (COBRA buttons and fields from
 * `@/theme/styledComponents`, FontAwesome icons, MUI 9 `sx`-only), the same look and keyboard
 * rules as the persona create / edit dialogs it mirrors.
 *
 * Fields: display name, `@`-prefixed handle (rule mirrored from `handleRule`; unique per
 * organization, case-insensitive: the server's 409 sentence is shown verbatim on the Handle
 * field), type, audience size and Verified (both default from the type until touched), bio, and
 * then **VOICE NOTES: a prominent, large, REQUIRED field** in its own framed block (COR-020: the
 * engine is only as believable as these notes), then an optional backstory and an optional AVATAR
 * (`TemplateAvatarField`, #57): a bundled-library pick (`avatarLibraryId`), an organization-level
 * upload (`avatarOrganizationMediaId`) or none.
 *
 * Errors (keyboard-accessible, never colour alone): Save is never disabled by an invalid form;
 * pressing it shows every inline problem (icon + words) and focuses the first invalid field. A
 * server 400 / 409 / 403 sentence appears in a `role="alert"` banner (the handle 409 also on the
 * field). Esc on a clean form closes; with work in it asks "Discard your changes?".
 *
 * Mounted only while `open` (each opening starts from the template, or empty). On success it
 * calls `invalidateTemplates()` so every list refreshes, then `onSaved(template)` and `onClose`.
 *
 * Content security (NFR-004): text goes to the server as typed (the sanitizer boundary) and is
 * only ever rendered back as React text.
 */

import { useId, useRef, useState, type FormEvent, type InputHTMLAttributes } from 'react'
import {
  Box,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Stack,
  Typography,
} from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faCircleInfo,
  faFloppyDisk,
  faQuoteLeft,
  faTriangleExclamation,
} from '@fortawesome/free-solid-svg-icons'
import type { PersonaLibraryTemplate, PersonaType } from '@/features/personas'
import CobraStyles from '@/theme/CobraStyles'
import { CobraLinkButton, CobraPrimaryButton, CobraTextField } from '@/theme/styledComponents'
import { DiscardChangesDialog } from '@/features/controller/personaEdit/DiscardChangesDialog'
import { HANDLE_MAX, normalizeHandle } from '@/features/controller/personaEdit/handleRule'
import {
  AUDIENCE_BAND_OPTIONS,
  DISPLAY_NAME_MAX,
  PERSONA_TYPE_OPTIONS,
  typeOption,
} from '@/features/controller/personaEdit/personaCreateForm'
import {
  BACKSTORY_MAX,
  BIO_MAX,
  VOICE_NOTES_MAX,
  countedLength,
} from '@/features/controller/personaEdit/personaEditForm'
import {
  MUTED_TEXT,
  STAFF_FIELD_SX,
} from '@/features/controller/personaEdit/personaEditStyles'
import { toTemplateError, createTemplate, patchTemplate } from '../services/templateService'
import { TemplateAvatarField } from './TemplateAvatarField'
import { invalidateTemplates } from '../hooks/usePersonaLibrary'
import {
  buildCreateBody,
  buildPatchBody,
  draftFromTemplate,
  effectiveBand,
  effectiveVerified,
  emptyTemplateDraft,
  validateTemplateDraft,
  type TemplateDraft,
} from '../templateForm'

export interface TemplateEditorDialogProps {
  readonly open: boolean
  /** The template being edited; absent = a new template. */
  readonly template?: PersonaLibraryTemplate
  readonly onClose: () => void
  /** Called once with the saved template, before `onClose`. */
  readonly onSaved: (saved: PersonaLibraryTemplate) => void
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

/** Hint (or problem) on the left, `n/max` on the right. */
function Help({ problem, hint, length, max, testId }: {
  readonly problem: string | undefined
  readonly hint: string
  readonly length: number
  readonly max: number
  readonly testId: string
}) {
  return (
    <Stack
      direction="row"
      component="span"
      sx={{ justifyContent: 'space-between', gap: 1, alignItems: 'flex-start' }}
    >
      <Box component="span">{problem !== undefined ? <Problem message={problem} /> : hint}</Box>
      <Box component="span" data-testid={testId} sx={{ flex: 'none', fontWeight: length > max ? 700 : 400 }}>
        {length}/{max}
      </Box>
    </Stack>
  )
}

type FieldName = 'displayName' | 'handle' | 'personaType' | 'voiceNotes'

function TemplateEditorForm({ template, onClose, onSaved }: Omit<TemplateEditorDialogProps, 'open'>) {
  const editing = template !== undefined
  const titleId = useId()
  const nameRef = useRef<HTMLInputElement>(null)
  const handleRef = useRef<HTMLInputElement>(null)
  const typeRef = useRef<HTMLSelectElement>(null)
  const voiceRef = useRef<HTMLTextAreaElement>(null)

  const [initial] = useState<TemplateDraft>(() =>
    template !== undefined ? draftFromTemplate(template) : emptyTemplateDraft())
  const [draft, setDraft] = useState<TemplateDraft>(initial)
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set())
  const [attempted, setAttempted] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<{
    readonly text: string
    readonly conflict: boolean
  } | null>(null)
  const [confirmingDiscard, setConfirmingDiscard] = useState(false)

  const problems = validateTemplateDraft(draft, template?.handle)
  const show = (field: keyof typeof problems) =>
    attempted || touched.has(field) ? problems[field] : undefined
  const touch = (field: string) => setTouched(previous => new Set(previous).add(field))
  const set = (patch: Partial<TemplateDraft>) => {
    if (error !== null) setError(null)
    setDraft(previous => ({ ...previous, ...patch }))
  }

  const dirty = JSON.stringify(draft) !== JSON.stringify(initial)
  const band = effectiveBand(draft)
  const verified = effectiveVerified(draft)
  const chosenType = typeOption(draft.personaType)
  const handleConflict = error?.conflict === true

  const submit = async () => {
    if (saving) return
    setAttempted(true)
    const focusOrder: readonly [FieldName, { current: HTMLElement | null }][] = [
      ['displayName', nameRef],
      ['handle', handleRef],
      ['personaType', typeRef],
      ['voiceNotes', voiceRef],
    ]
    for (const [field, ref] of focusOrder) {
      if (problems[field] !== undefined) return void ref.current?.focus()
    }
    if (Object.keys(problems).length > 0) return
    setSaving(true)
    try {
      let saved: PersonaLibraryTemplate
      if (template !== undefined) {
        const patch = buildPatchBody(template, draft)
        if (Object.keys(patch).length === 0) {
          onClose()
          return
        }
        saved = await patchTemplate(template.id, patch)
      } else {
        const body = buildCreateBody(draft)
        if (body === undefined) return
        saved = await createTemplate(body)
      }
      invalidateTemplates()
      onSaved(saved)
      onClose()
    } catch (failure) {
      const problem = toTemplateError(failure)
      if (problem.mayHaveSaved) invalidateTemplates()
      setError({ text: problem.message, conflict: problem.kind === 'conflict' })
      if (problem.kind === 'conflict') handleRef.current?.focus()
    } finally {
      setSaving(false)
    }
  }

  const readOnly = saving ? { readOnly: true } : {}
  const dismiss = (_event: object, reason: 'backdropClick' | 'escapeKeyDown') => {
    if (saving) return
    if (!dirty) onClose()
    else if (reason === 'escapeKeyDown') setConfirmingDiscard(true)
  }
  const paperAsForm: object = {
    component: 'form',
    noValidate: true,
    'aria-busy': saving,
    onSubmit: (event: FormEvent<HTMLElement>) => {
      event.preventDefault()
      void submit()
    },
  }
  const shownHandle = normalizeHandle(draft.handle)
  const nameProblem = show('displayName')
  const handleProblemText = show('handle')
  const typeProblem = show('personaType')
  const voiceProblem = show('voiceNotes')

  return (
    <>
      <Dialog
        open
        onClose={dismiss}
        maxWidth="md"
        fullWidth
        scroll="paper"
        transitionDuration={0}
        aria-labelledby={titleId}
        slotProps={{ paper: paperAsForm }}
      >
        <DialogTitle id={titleId} sx={{ fontSize: 18, fontWeight: 700, pb: 0.5 }}>
          {editing ? `Edit template: ${template.displayName}` : 'New template'}
        </DialogTitle>
        <DialogContent dividers sx={{ padding: CobraStyles.Padding.DialogContent }}>
          <Stack sx={{ gap: CobraStyles.Spacing.FormFields }}>
            <Stack direction="row" sx={{ gap: 1, alignItems: 'flex-start' }}>
              <Box component="span" sx={{ mt: '3px' }}>
                <FontAwesomeIcon icon={faCircleInfo} aria-hidden />
              </Box>
              <Typography variant="body2">
                A template belongs to your organization and can be used in any exercise. Creating
                a persona from it copies these fields; editing the template later never changes a
                persona that already exists.
              </Typography>
            </Stack>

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
                  'data-testid': 'template-display-name',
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
                  : handleConflict && error !== null
                    ? <Problem message={error.text} />
                    : `Letters, numbers and underscores, up to ${HANDLE_MAX}. Unique in your organization's library.`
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
                  'data-testid': 'template-handle',
                  'aria-invalid': handleProblemText !== undefined || handleConflict,
                  spellCheck: false,
                },
              }}
            />

            <Stack direction={{ xs: 'column', sm: 'row' }} sx={{ gap: CobraStyles.Spacing.FormFields }}>
              <CobraTextField
                label="Persona type"
                select
                required
                size="small"
                sx={STAFF_FIELD_SX}
                fullWidth
                disabled={saving}
                value={draft.personaType}
                onChange={event => set({ personaType: event.target.value as PersonaType | '' })}
                onBlur={() => touch('personaType')}
                error={typeProblem !== undefined}
                helperText={
                  typeProblem !== undefined
                    ? <Problem message={typeProblem} />
                    : chosenType !== undefined
                      ? `A ${chosenType.kind === 'org' ? 'organisation' : 'person'}. Sets the default audience size and verification.`
                      : 'Choose what kind of account this is.'
                }
                slotProps={{
                  inputLabel: { shrink: true },
                  select: { native: true },
                  htmlInput: {
                    ref: typeRef,
                    'data-testid': 'template-type',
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
                disabled={saving}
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
                  htmlInput: { 'data-testid': 'template-band' },
                }}
              >
                {band === '' ? <option value="">Set by the type</option> : null}
                {AUDIENCE_BAND_OPTIONS.map(option => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </CobraTextField>
            </Stack>

            <FormControlLabel
              control={
                <Checkbox
                  checked={verified}
                  disabled={saving}
                  onChange={event => set({ verified: event.target.checked })}
                  slotProps={{
                    input: { 'data-testid': 'template-verified' } as InputHTMLAttributes<HTMLInputElement>,
                  }}
                />
              }
              label={
                verified
                  ? 'Verified: participants will see the verified seal'
                  : 'Not verified: participants will see no verified seal'
              }
            />

            <CobraTextField
              label="Bio"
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
                <Help
                  problem={problems.bio}
                  hint="Plain text. Leave empty for no bio."
                  length={countedLength(draft.bio)}
                  max={BIO_MAX}
                  testId="template-bio-counter"
                />
              }
              slotProps={{ input: readOnly, htmlInput: { 'data-testid': 'template-bio' } }}
            />

            <Box
              component="section"
              aria-label="Voice notes"
              sx={{
                border: '2px solid',
                borderColor: voiceProblem !== undefined ? 'notifications.errorText' : 'primary.main',
                borderRadius: 1,
                padding: '12px 14px',
                bgcolor: 'grey.50',
              }}
            >
              <Stack direction="row" sx={{ gap: 0.75, alignItems: 'center', mb: 1 }}>
                <FontAwesomeIcon icon={faQuoteLeft} aria-hidden />
                <Typography sx={{ fontSize: 14, fontWeight: 800, letterSpacing: '.04em' }}>
                  VOICE NOTES (required)
                </Typography>
              </Stack>
              <Typography variant="body2" sx={{ color: MUTED_TEXT, mb: 1 }}>
                The most important field. Describe how this account sounds: tone, vocabulary,
                habits, what it would never say. Controllers ghost-write from it and the AI voices
                the persona from it.
              </Typography>
              <CobraTextField
                label="Voice notes"
                size="small"
                sx={STAFF_FIELD_SX}
                fullWidth
                required
                multiline
                minRows={8}
                maxRows={20}
                value={draft.voiceNotes}
                onChange={event => set({ voiceNotes: event.target.value })}
                onBlur={() => touch('voiceNotes')}
                error={voiceProblem !== undefined}
                helperText={
                  <Help
                    problem={voiceProblem}
                    hint="Plain text. Line breaks are fine."
                    length={countedLength(draft.voiceNotes)}
                    max={VOICE_NOTES_MAX}
                    testId="template-voice-notes-counter"
                  />
                }
                slotProps={{
                  input: readOnly,
                  htmlInput: {
                    ref: voiceRef,
                    'data-testid': 'template-voice-notes',
                    'aria-invalid': voiceProblem !== undefined,
                  },
                }}
              />
            </Box>

            <CobraTextField
              label="Backstory (optional)"
              size="small"
              sx={STAFF_FIELD_SX}
              fullWidth
              multiline
              minRows={3}
              maxRows={10}
              value={draft.backstory}
              onChange={event => set({ backstory: event.target.value })}
              error={problems.backstory !== undefined}
              helperText={
                <Help
                  problem={problems.backstory}
                  hint="Staff-only history that keeps the persona consistent."
                  length={countedLength(draft.backstory)}
                  max={BACKSTORY_MAX}
                  testId="template-backstory-counter"
                />
              }
              slotProps={{ input: readOnly, htmlInput: { 'data-testid': 'template-backstory' } }}
            />

            <TemplateAvatarField
              avatar={draft.avatar}
              personaType={draft.personaType}
              displayName={draft.displayName}
              disabled={saving}
              onChange={avatar => set({ avatar })}
            />

            <Typography variant="caption" sx={{ color: MUTED_TEXT }}>
              {shownHandle === '' ? '' : `Participants will see @${shownHandle}.`}
            </Typography>

            <Box role="alert" data-testid="template-error">
              {error !== null ? (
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
                    <strong>Not saved.</strong>{' '}
                    <span data-testid="template-error-text">{error.text}</span>
                  </Typography>
                </Stack>
              ) : null}
            </Box>
          </Stack>
        </DialogContent>
        <DialogActions sx={{ padding: CobraStyles.Padding.DialogContent, gap: 1 }}>
          <Typography variant="body2" sx={{ flex: 1, color: MUTED_TEXT }}>
            {saving ? 'Saving…' : ''}
          </Typography>
          <CobraLinkButton
            disabled={saving}
            onClick={() => (dirty ? setConfirmingDiscard(true) : onClose())}
          >
            Cancel
          </CobraLinkButton>
          <CobraPrimaryButton
            type="submit"
            disabled={saving}
            startIcon={<FontAwesomeIcon icon={faFloppyDisk} />}
          >
            {saving ? 'Saving…' : editing ? 'Save template' : 'Create template'}
          </CobraPrimaryButton>
        </DialogActions>
      </Dialog>
      <DiscardChangesDialog
        open={confirmingDiscard}
        handle={shownHandle}
        subject={editing ? 'this template' : 'the new template'}
        onKeepEditing={() => setConfirmingDiscard(false)}
        onDiscard={() => {
          setConfirmingDiscard(false)
          onClose()
        }}
      />
    </>
  )
}

/** The persona-template editor. See the module header. */
export function TemplateEditorDialog({ open, ...rest }: TemplateEditorDialogProps) {
  return open ? <TemplateEditorForm {...rest} /> : null
}
