/**
 * features/personaLibrary/components/CastEditorDialog.tsx
 * ---------------------------------------------------------------------------
 * The create / edit dialog of one persona CAST (persona-management story 02, #54; COR-021). STAFF
 * world: COBRA dialog (COBRA buttons and fields from `@/theme/styledComponents`, FontAwesome
 * icons, MUI 9 `sx`-only), the same shell and keyboard rules as `TemplateEditorDialog`.
 *
 * Fields: name (required, 1-80), description (optional, <= 500), and the MEMBERS: the cast's
 * templates in seeding order. Members are listed with Move up / Move down / Remove buttons (no
 * drag-only interaction: keyboard-operable); an ARCHIVED template that is already a member stays
 * listed and says "Archived" in words plus that it is skipped when seeding. Below the list a small
 * picker lists the library's active templates not yet in the cast (with a filter) and an Add
 * button for each. At most 200 members; a template at most once.
 *
 * Errors (never colour alone): Save shows inline problems (icon + words) and focuses the first
 * invalid field; a server 400 / 409 / 403 sentence appears verbatim in a `role="alert"` banner
 * (the duplicate-name 409 also on the Name field). Esc on a clean form closes; with work in it
 * asks "Discard your changes?". Mounted only while open; editing loads the members first
 * (`getCast`). On success it calls `invalidateCasts()`, `onSaved(cast)` and `onClose`.
 */

import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react'
import { Box, Dialog, DialogActions, DialogContent, DialogTitle, Stack, Typography } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faArrowDown,
  faArrowUp,
  faBoxArchive,
  faCircleNotch,
  faFloppyDisk,
  faPlus,
  faTrashCan,
  faTriangleExclamation,
} from '@fortawesome/free-solid-svg-icons'
import CobraStyles from '@/theme/CobraStyles'
import {
  CobraLinkButton,
  CobraPrimaryButton,
  CobraSecondaryButton,
  CobraTextField,
} from '@/theme/styledComponents'
import { DiscardChangesDialog } from '@/features/controller/personaEdit/DiscardChangesDialog'
import { STAFF_FIELD_SX } from '@/features/controller/personaEdit/personaEditStyles'
import { usePersonaLibrary } from '../hooks/usePersonaLibrary'
import { invalidateCasts } from '../hooks/usePersonaCasts'
import { createCast, getCast, patchCast, toCastError } from '../services/castService'
import { CAST_DESCRIPTION_MAX, CAST_MEMBERS_MAX, CAST_NAME_MAX } from '../services/castMock'
import { TYPE_LABEL } from '../templateLabels'
import type { CastMember, CastSummary } from '../types/cast'

export interface CastEditorDialogProps {
  /** The cast being edited; absent = a new cast. */
  readonly cast?: CastSummary
  readonly onClose: () => void
  /** Called once with the saved cast, before `onClose`. */
  readonly onSaved: (saved: CastSummary) => void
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

/** The member a template becomes in the editor (name, handle, archived: what the row needs). */
interface DraftMember {
  readonly id: string
  readonly displayName: string
  readonly handle: string
  readonly personaType: string
  readonly archived: boolean
}

function CastEditorForm({ cast, onClose, onSaved }: CastEditorDialogProps) {
  const editing = cast !== undefined
  const titleId = useId()
  const nameRef = useRef<HTMLInputElement>(null)
  // The cast as first opened: the member load runs once per open (a parent refetch hands us a new
  // object of the same id and must not overwrite unsaved edits).
  const castRef = useRef(cast)
  const castId = cast?.id
  // Set by `move` when the moved row's own button gets disabled; consumed after the re-render.
  const pendingFocus = useRef<string | null>(null)
  const { templates } = usePersonaLibrary({ includeArchived: true })
  const [name, setName] = useState(cast?.name ?? '')
  const [description, setDescription] = useState(cast?.description ?? '')
  const [members, setMembers] = useState<readonly DraftMember[]>([])
  const [initialKey, setInitialKey] = useState(
    () => JSON.stringify([cast?.name ?? '', cast?.description ?? '', []]),
  )
  const [loadingMembers, setLoadingMembers] = useState(editing)
  const [loadError, setLoadError] = useState<string | undefined>(undefined)
  const [attempted, setAttempted] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<
    { readonly text: string; readonly conflict: boolean } | null
  >(null)
  const [pickFilter, setPickFilter] = useState('')
  const [confirmingDiscard, setConfirmingDiscard] = useState(false)

  useEffect(() => {
    const opened = castRef.current
    if (castId === undefined || opened === undefined) return undefined
    let cancelled = false
    getCast(castId)
      .then(detail => {
        if (cancelled) return
        const loaded: DraftMember[] = detail.members.map((member: CastMember) => ({
          id: member.id,
          displayName: member.displayName,
          handle: member.handle,
          personaType: member.personaType,
          archived: member.archived,
        }))
        setMembers(loaded)
        setInitialKey(JSON.stringify([opened.name, opened.description, loaded.map(m => m.id)]))
        setLoadingMembers(false)
      })
      .catch((failure: unknown) => {
        if (cancelled) return
        setLoadError(toCastError(failure).message)
        setLoadingMembers(false)
      })
    return () => {
      cancelled = true
    }
  }, [castId])

  useEffect(() => {
    const testId = pendingFocus.current
    if (testId === null) return
    pendingFocus.current = null
    document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)?.focus()
  }, [members])

  const dirty = JSON.stringify([name, description, members.map(m => m.id)]) !== initialKey
  const nameProblem = name.trim() === ''
    ? 'Name the cast.'
    : [...name.trim()].length > CAST_NAME_MAX
      ? `The name can be at most ${CAST_NAME_MAX} characters.`
      : undefined
  const descriptionProblem = [...description.trim()].length > CAST_DESCRIPTION_MAX
    ? `The description can be at most ${CAST_DESCRIPTION_MAX} characters.`
    : undefined
  const membersProblem = members.length > CAST_MEMBERS_MAX
    ? `A cast can hold at most ${CAST_MEMBERS_MAX} templates.`
    : undefined
  const nameConflict = error?.conflict === true

  const memberIds = useMemo(() => new Set(members.map(m => m.id)), [members])
  const query = pickFilter.trim().toLowerCase()
  const candidates = templates
    .filter(template => !template.archived && !memberIds.has(template.id))
    .filter(template => query === ''
      || `${template.displayName} ${template.handle}`.toLowerCase().includes(query))
    .sort((a, b) => a.displayName.localeCompare(b.displayName))

  const move = (index: number, by: -1 | 1) => {
    if (error !== null) setError(null)
    // Reaching either end disables the button that was just pressed: hand focus to its sibling.
    const landed = index + by
    const moved = members[index]
    if (moved !== undefined && landed >= 0 && landed < members.length) {
      if (by === -1 && landed === 0) pendingFocus.current = `cast-down-${moved.id}`
      if (by === 1 && landed === members.length - 1) pendingFocus.current = `cast-up-${moved.id}`
    }
    setMembers(previous => {
      const target = index + by
      if (target < 0 || target >= previous.length) return previous
      const next = [...previous]
      const moving = next[index]
      const other = next[target]
      if (moving === undefined || other === undefined) return previous
      next[index] = other
      next[target] = moving
      return next
    })
  }

  const submit = async () => {
    if (saving || loadingMembers || loadError !== undefined) return
    setAttempted(true)
    if (nameProblem !== undefined) return void nameRef.current?.focus()
    if (descriptionProblem !== undefined || membersProblem !== undefined) return
    setSaving(true)
    try {
      const body = {
        name: name.trim(),
        description: description.trim(),
        templateIds: members.map(member => member.id),
      }
      const saved = cast !== undefined ? await patchCast(cast.id, body) : await createCast(body)
      invalidateCasts()
      onSaved(saved)
      onClose()
    } catch (failure) {
      const problem = toCastError(failure)
      if (problem.mayHaveSaved) invalidateCasts()
      setError({ text: problem.message, conflict: problem.kind === 'conflict' })
      if (problem.kind === 'conflict') nameRef.current?.focus()
    } finally {
      setSaving(false)
    }
  }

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
          {editing ? `Edit cast: ${cast.name}` : 'New cast'}
        </DialogTitle>
        <DialogContent dividers sx={{ padding: CobraStyles.Padding.DialogContent }}>
          <Stack sx={{ gap: CobraStyles.Spacing.FormFields }}>
            <Typography variant="body2">
              A cast is a named, ordered set of your organization&apos;s templates. Seeding an
              exercise from it creates one persona per template, in this order, and skips any that
              the exercise already has.
            </Typography>

            <CobraTextField
              label="Name"
              size="small"
              sx={STAFF_FIELD_SX}
              fullWidth
              required
              autoFocus
              autoComplete="off"
              value={name}
              onChange={event => {
                if (error !== null) setError(null)
                setName(event.target.value)
              }}
              error={(attempted && nameProblem !== undefined) || nameConflict}
              helperText={
                attempted && nameProblem !== undefined
                  ? <Problem message={nameProblem} />
                  : nameConflict && error !== null
                    ? <Problem message={error.text} />
                    : `Unique in your organization, archived casts included (${[...name].length}/${CAST_NAME_MAX}).`
              }
              slotProps={{
                input: saving ? { readOnly: true } : {},
                htmlInput: { ref: nameRef, 'data-testid': 'cast-name' },
              }}
            />
            <CobraTextField
              label="Description"
              size="small"
              sx={STAFF_FIELD_SX}
              fullWidth
              multiline
              minRows={2}
              value={description}
              onChange={event => {
                if (error !== null) setError(null)
                setDescription(event.target.value)
              }}
              error={descriptionProblem !== undefined}
              helperText={
                descriptionProblem !== undefined
                  ? <Problem message={descriptionProblem} />
                  : `Optional (${[...description].length}/${CAST_DESCRIPTION_MAX}).`
              }
              slotProps={{
                input: saving ? { readOnly: true } : {},
                htmlInput: { 'data-testid': 'cast-description' },
              }}
            />

            <Box component="section" aria-labelledby={`${titleId}-members`}>
              <Typography
                id={`${titleId}-members`}
                component="h3"
                sx={{ fontSize: 14, fontWeight: 700 }}
              >
                Templates in this cast ({members.length})
              </Typography>
              {loadingMembers ? (
                <Stack role="status" direction="row" sx={{ gap: 1, mt: 1, alignItems: 'center' }}>
                  <FontAwesomeIcon icon={faCircleNotch} spin aria-hidden />
                  <Typography variant="body2">Loading the cast&hellip;</Typography>
                </Stack>
              ) : loadError !== undefined ? (
                <Box role="alert" sx={{ mt: 1 }}><Problem message={loadError} /></Box>
              ) : members.length === 0 ? (
                <Typography variant="body2" sx={{ mt: 1 }} data-testid="cast-members-empty">
                  No templates yet. Add some from the list below.
                </Typography>
              ) : (
                <Stack
                  component="ol"
                  data-testid="cast-members"
                  sx={{ m: 0, mt: 1, p: 0, listStyle: 'none', gap: 0.5 }}
                >
                  {members.map((member, index) => (
                    <Stack
                      component="li"
                      key={member.id}
                      direction="row"
                      data-testid={`cast-member-${member.id}`}
                      sx={{ gap: 1, alignItems: 'center', fontSize: 13, flexWrap: 'wrap' }}
                    >
                      <Box component="span" sx={{ width: 24, textAlign: 'right' }}>{index + 1}.</Box>
                      <Box component="span" sx={{ fontWeight: 600 }}>{member.displayName}</Box>
                      <Box component="span">@{member.handle}</Box>
                      <Box component="span">{TYPE_LABEL[member.personaType] ?? member.personaType}</Box>
                      {member.archived ? (
                        <Stack
                          direction="row"
                          component="span"
                          data-testid={`cast-member-archived-${member.id}`}
                          sx={{ gap: 0.5, alignItems: 'center', fontStyle: 'italic' }}
                        >
                          <FontAwesomeIcon icon={faBoxArchive} aria-hidden />
                          Archived (skipped when seeding)
                        </Stack>
                      ) : null}
                      <Box sx={{ flex: 1 }} />
                      <CobraSecondaryButton
                        size="small"
                        disabled={saving || index === 0}
                        aria-label={`Move ${member.displayName} up`}
                        data-testid={`cast-up-${member.id}`}
                        onClick={() => move(index, -1)}
                        startIcon={<FontAwesomeIcon icon={faArrowUp} />}
                        sx={{ fontSize: 12 }}
                      >
                        Up
                      </CobraSecondaryButton>
                      <CobraSecondaryButton
                        size="small"
                        disabled={saving || index === members.length - 1}
                        aria-label={`Move ${member.displayName} down`}
                        data-testid={`cast-down-${member.id}`}
                        onClick={() => move(index, 1)}
                        startIcon={<FontAwesomeIcon icon={faArrowDown} />}
                        sx={{ fontSize: 12 }}
                      >
                        Down
                      </CobraSecondaryButton>
                      <CobraSecondaryButton
                        size="small"
                        disabled={saving}
                        aria-label={`Remove ${member.displayName} from the cast`}
                        data-testid={`cast-remove-${member.id}`}
                        onClick={() => {
                          setMembers(previous => previous.filter(m => m.id !== member.id))
                        }}
                        startIcon={<FontAwesomeIcon icon={faTrashCan} />}
                        sx={{ fontSize: 12 }}
                      >
                        Remove
                      </CobraSecondaryButton>
                    </Stack>
                  ))}
                </Stack>
              )}
              {membersProblem !== undefined ? (
                <Box role="alert" sx={{ mt: 1 }}><Problem message={membersProblem} /></Box>
              ) : null}
            </Box>

            <Box component="section" aria-labelledby={`${titleId}-pick`}>
              <Typography id={`${titleId}-pick`} component="h3" sx={{ fontSize: 14, fontWeight: 700 }}>
                Add templates from the library
              </Typography>
              <CobraTextField
                size="small"
                placeholder="Filter by name or handle…"
                autoComplete="off"
                value={pickFilter}
                onChange={event => setPickFilter(event.target.value)}
                sx={{ mt: 1, minWidth: 280 }}
                slotProps={{
                  htmlInput: {
                    'aria-label': 'Filter library templates',
                    'data-testid': 'cast-pick-filter',
                  },
                }}
              />
              {candidates.length === 0 ? (
                <Typography variant="body2" sx={{ mt: 1 }} data-testid="cast-pick-empty">
                  {query === ''
                    ? 'Every active template is already in this cast.'
                    : 'No templates match this filter.'}
                </Typography>
              ) : (
                <Stack
                  component="ul"
                  data-testid="cast-pick-list"
                  sx={{ m: 0, mt: 1, p: 0, listStyle: 'none', gap: 0.5, maxHeight: 220, overflowY: 'auto' }}
                >
                  {candidates.map(template => (
                    <Stack
                      component="li"
                      key={template.id}
                      direction="row"
                      sx={{ gap: 1, alignItems: 'center', fontSize: 13 }}
                    >
                      <Box component="span" sx={{ fontWeight: 600 }}>{template.displayName}</Box>
                      <Box component="span">@{template.handle}</Box>
                      <Box component="span">{TYPE_LABEL[template.personaType] ?? template.personaType}</Box>
                      <Box sx={{ flex: 1 }} />
                      <CobraSecondaryButton
                        size="small"
                        disabled={saving || loadingMembers || loadError !== undefined}
                        aria-label={`Add ${template.displayName} to the cast`}
                        data-testid={`cast-add-${template.id}`}
                        onClick={() => {
                          if (error !== null) setError(null)
                          setMembers(previous => [...previous, {
                            id: template.id,
                            displayName: template.displayName,
                            handle: template.handle,
                            personaType: template.personaType,
                            archived: false,
                          }])
                        }}
                        startIcon={<FontAwesomeIcon icon={faPlus} />}
                        sx={{ fontSize: 12 }}
                      >
                        Add
                      </CobraSecondaryButton>
                    </Stack>
                  ))}
                </Stack>
              )}
            </Box>

            <Box role="alert" data-testid="cast-editor-error">
              {error !== null && !nameConflict ? <Problem message={error.text} /> : null}
            </Box>
          </Stack>
        </DialogContent>
        <DialogActions sx={{ padding: CobraStyles.Padding.DialogContent }}>
          <CobraLinkButton
            onClick={() => (dirty ? setConfirmingDiscard(true) : onClose())}
            disabled={saving}
          >
            Cancel
          </CobraLinkButton>
          <CobraPrimaryButton
            type="submit"
            disabled={saving || loadingMembers}
            data-testid="cast-save"
            startIcon={
              <FontAwesomeIcon icon={saving ? faCircleNotch : faFloppyDisk} spin={saving} />
            }
          >
            {saving ? 'Saving…' : 'Save cast'}
          </CobraPrimaryButton>
        </DialogActions>
      </Dialog>
      <DiscardChangesDialog
        open={confirmingDiscard}
        handle=""
        subject={editing ? 'this cast' : 'the new cast'}
        onKeepEditing={() => setConfirmingDiscard(false)}
        onDiscard={() => {
          setConfirmingDiscard(false)
          onClose()
        }}
      />
    </>
  )
}

export function CastEditorDialog(props: CastEditorDialogProps) {
  return <CastEditorForm {...props} />
}
