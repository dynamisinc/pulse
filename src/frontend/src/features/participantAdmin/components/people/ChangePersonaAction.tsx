/**
 * features/participantAdmin/components/people/ChangePersonaAction.tsx
 * ---------------------------------------------------------------------------
 * "Change persona" on a roster row (#1099): the button and its dialog. Staff move someone to an
 * organization persona, or back to their own citizen persona, without uploading the list again.
 *
 * The rules are the CSV import's, decided by the server: an organization persona of this exercise
 * that is not archived, shared with other participants if staff want, and taken out of the AI cast.
 * The dialog says the two things staff would otherwise find out later: earlier posts keep the
 * earlier persona, and the participant stays signed in.
 *
 * A11y: a labelled native select with option groups; Cancel and Escape close it unless a request is
 * running; a refusal shows inside, as text with an icon in an alert; focus returns to the button.
 * The result is announced by the page's live region. World: STAFF, COBRA, FontAwesome only.
 */

import { useRef, useState, type FormEvent } from 'react'
import { Box, Dialog, DialogActions, DialogContent, DialogTitle, Stack, Typography } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faTriangleExclamation, faUserPen } from '@fortawesome/free-solid-svg-icons'
import { CobraLinkButton, CobraPrimaryButton, CobraTextField } from '@/theme/styledComponents'
import { useStaffPersonas } from '@/features/personas'
import { useChangePersona } from '../../hooks/useRosterMutations'
import type { RosterError } from '../../services/rosterService'
import type { RosterEntryDto } from '../../types'
import type { RosterActionReport } from './rosterActions'
import {
  changedMessage,
  consequenceText,
  heldAs,
  orgPersonaOptions,
  OWN_CITIZEN,
  personaFailureMessage,
  selectionNote,
} from './personaChange'

export interface ChangePersonaActionProps {
  readonly entry: RosterEntryDto
  readonly onReport: (report: RosterActionReport) => void
}

const BUTTON_SX = {
  padding: '2px 8px',
  minWidth: 0,
  fontSize: 12.5,
  whiteSpace: 'nowrap',
} as const

/** The button (a fragment child of the row's action group) and, while open, its dialog. */
export function ChangePersonaAction({ entry, onReport }: ChangePersonaActionProps) {
  const [open, setOpen] = useState(false)
  const openerRef = useRef<HTMLButtonElement>(null)

  const close = () => {
    setOpen(false)
    // Restore focus after the dialog has unmounted. The button outlives the change.
    setTimeout(() => openerRef.current?.focus(), 0)
  }

  return (
    <>
      <CobraLinkButton
        ref={openerRef}
        type="button"
        data-roster-action="changePersona"
        aria-label={`Change persona for ${entry.name}`}
        startIcon={<FontAwesomeIcon icon={faUserPen} />}
        sx={BUTTON_SX}
        onClick={() => setOpen(true)}
      >
        Change persona
      </CobraLinkButton>
      {open ? <ChangePersonaDialog entry={entry} onReport={onReport} onClose={close} /> : null}
    </>
  )
}

interface ChangePersonaDialogProps extends ChangePersonaActionProps {
  readonly onClose: () => void
}

/** Mounted only while open, so the persona list is read when staff ask for it. */
function ChangePersonaDialog({ entry, onReport, onClose }: ChangePersonaDialogProps) {
  const { personas, loading, error: listError } = useStaffPersonas()
  const mutation = useChangePersona()
  const inFlight = useRef(false)
  const [choice, setChoice] = useState('')
  const [failure, setFailure] = useState<string | undefined>(undefined)
  const [missing, setMissing] = useState(false)

  const pending = mutation.isPending
  const options = orgPersonaOptions(personas)
  const current = heldAs(entry)
  const note = selectionNote(options.find(persona => persona.handle === choice))
  const idPrefix = `roster-persona-${entry.id}`
  const close = pending ? undefined : onClose

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    // Synchronous guard: `pending` turns true only on a later render.
    if (inFlight.current) return
    if (choice === '') {
      setMissing(true)
      return
    }
    inFlight.current = true
    setFailure(undefined)
    try {
      const result = await mutation.mutateAsync({
        participantId: entry.id,
        target: choice === OWN_CITIZEN ? { ownCitizen: true } : { personaHandle: choice },
      })
      onReport({ tone: 'success', message: changedMessage(entry.name, result) })
      onClose()
    } catch (error) {
      const rosterError = error as RosterError
      const message = personaFailureMessage(rosterError, entry.name)
      if (rosterError.status === 404) {
        onReport({ tone: 'error', message })
        onClose()
      } else {
        setFailure(message)
      }
    } finally {
      inFlight.current = false
    }
  }

  return (
    <Dialog
      open
      onClose={close}
      disableRestoreFocus
      maxWidth="sm"
      fullWidth
      aria-labelledby={`${idPrefix}-title`}
      aria-describedby={`${idPrefix}-body`}
    >
      <Box component="form" noValidate onSubmit={event => { void submit(event) }}>
        <DialogTitle id={`${idPrefix}-title`} sx={{ fontSize: 16, fontWeight: 700 }}>
          Change persona for {entry.name}
        </DialogTitle>
        <DialogContent>
          <Typography id={`${idPrefix}-body`} variant="body2" sx={{ mb: 2 }}>
            {consequenceText(entry)}
          </Typography>
          <CobraTextField
            id={`${idPrefix}-select`}
            label="Post as"
            select
            fullWidth
            autoFocus
            value={choice}
            disabled={pending}
            error={missing}
            onChange={event => {
              setChoice(event.target.value)
              setMissing(false)
              setFailure(undefined)
            }}
            helperText={missing
              ? 'Choose a persona.'
              : listError !== undefined && listError !== null
                ? 'The organization personas could not be loaded. Close this and try again.'
                : loading ? 'Loading the organization personas…' : note}
            slotProps={{ select: { native: true }, inputLabel: { shrink: true } }}
          >
            <option value="">Choose a persona</option>
            {current === OWN_CITIZEN
              ? null
              : <option value={OWN_CITIZEN}>{entry.name}, as themselves (citizen)</option>}
            <optgroup label="Organizations">
              {options.filter(persona => persona.handle !== current).map(persona => (
                <option key={persona.id} value={persona.handle}>
                  {persona.displayName} (@{persona.handle})
                </option>
              ))}
            </optgroup>
          </CobraTextField>
          <div role="alert">
            {failure !== undefined
              ? (
                <Stack
                  direction="row"
                  sx={{ mt: 1.5, gap: 1, alignItems: 'flex-start', color: 'notifications.errorText' }}
                >
                  <Box component="span" sx={{ mt: '2px' }}>
                    <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden />
                  </Box>
                  <Typography variant="body2">{failure}</Typography>
                </Stack>
              )
              : null}
          </div>
        </DialogContent>
        <DialogActions sx={{ padding: '8px 20px 16px', gap: 1 }}>
          <CobraLinkButton type="button" disabled={pending} onClick={onClose}>Cancel</CobraLinkButton>
          <CobraPrimaryButton type="submit" disabled={pending}>
            {pending ? 'Changing…' : 'Change persona'}
          </CobraPrimaryButton>
        </DialogActions>
      </Box>
    </Dialog>
  )
}
