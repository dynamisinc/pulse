/**
 * features/exerciseLifecycleAdmin/components/DeleteExerciseDialog.tsx
 * ---------------------------------------------------------------------------
 * The DELETE row action's confirm step (#581):
 * `POST /api/org/exercises/{exerciseId}/delete`.
 *
 * Deleting removes the exercise and everything in it, and nothing brings it back, so the person
 * types the exercise's name first. The server makes the same comparison and is the authority; the
 * check here only keeps the button from being pressed too early. The row offers this for a Build
 * exercise that never ran. The server still refuses one that did, or the one this person is signed
 * in to, and the dialog then stays open and says what to do instead (`role="alert"`).
 *
 * After a delete the row is gone, so the control that opened the dialog is too. `onDeleted` tells
 * `ExerciseManagementPage`, which moves focus once the row has left the list. A 404 (it is
 * already gone, or this person no longer plans it) is a toast, because the list re-read can take
 * this dialog with it.
 *
 * Pending posture as `RenameExerciseDialog`: `aria-disabled` controls, Esc and Cancel ignored
 * while the request is in flight.
 *
 * World: STAFF (COBRA). FontAwesome only; MUI 9 `sx`-only system props.
 */

import { useId, useState, type FormEvent } from 'react'
import { toast } from 'react-toastify'
import { Dialog, DialogActions, DialogContent, DialogTitle, Typography } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCircleExclamation, faTrash } from '@fortawesome/free-solid-svg-icons'
import { CobraDeleteButton, CobraLinkButton, CobraTextField } from '@/theme/styledComponents'
import { useDeleteExercise } from '../hooks/useExerciseRowActions'
import {
  isExerciseNotFoundError,
  isNotDeletableError,
  isSignedInToItError,
  type OrgExerciseError,
} from '../services/orgExercisesService'
import type { OrgExercise } from '../types'

const PENDING_SX = {
  '&[aria-disabled="true"]': { opacity: 0.6, cursor: 'default' },
} as const

function reasonText(error: OrgExerciseError): string {
  if (isNotDeletableError(error)) {
    return 'Only an exercise that is still in Build and never ran can be deleted. '
      + 'If it ran, archive it instead.'
  }
  if (isSignedInToItError(error)) {
    return 'You are signed in to this exercise. Switch to another exercise first, or ask an org '
      + 'admin to delete it.'
  }
  return error.serverMessage ?? 'Try again.'
}

export interface DeleteExerciseDialogProps {
  /** The Build row being deleted. */
  readonly exercise: OrgExercise
  /** Closes the dialog on Cancel / Esc when nothing is in flight, and after a delete. */
  readonly onClose: () => void
  /** Called with the exercise's id once it is, or may be, gone from the list. */
  readonly onDeleted: (exerciseId: string) => void
}

/** The type-the-name delete confirm. See the module header. */
export function DeleteExerciseDialog({ exercise, onClose, onDeleted }: DeleteExerciseDialogProps) {
  const remove = useDeleteExercise()
  const [typed, setTyped] = useState('')
  const titleId = useId()
  const bodyId = useId()
  const errorId = useId()

  const pending = remove.isPending
  const matches = typed.trim() === exercise.name.trim()
  const errorText = remove.error === null ? undefined : reasonText(remove.error)

  const close = () => {
    if (!pending) onClose()
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (pending || !matches) return
    // `mutateAsync`, not `mutate` callbacks: the list re-read unmounts this row (and this dialog)
    // before a per-call `onSuccess` would run. The failure is rendered from `remove.error`.
    remove.mutateAsync({ exerciseId: exercise.exerciseId, confirmName: typed })
      .then(() => {
        toast.success(`${exercise.name} was deleted.`)
        onDeleted(exercise.exerciseId)
        onClose()
      })
      .catch((error: unknown) => {
        if (!isExerciseNotFoundError(error)) return
        toast.error(
          `${exercise.name} was not deleted. It is already gone, or you are no longer its planner.`,
        )
        onDeleted(exercise.exerciseId)
        onClose()
      })
  }

  return (
    <Dialog
      open
      onClose={close}
      maxWidth="xs"
      fullWidth
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      data-testid="delete-exercise-dialog"
    >
      <form onSubmit={submit} noValidate>
        <DialogTitle id={titleId} sx={{ fontSize: 15, fontWeight: 800 }}>
          Delete the exercise?
        </DialogTitle>
        <DialogContent>
          <Typography id={bodyId} component="div" sx={{ fontSize: 13, lineHeight: 1.5 }}>
            <strong data-testid="delete-exercise-name">{exercise.name}</strong> is deleted for good,
            with its accounts, personas, run sheet, posts and media. This cannot be undone.
            Type the exercise’s name to confirm.
          </Typography>
          <CobraTextField
            label="Exercise name"
            value={typed}
            onChange={event => setTyped(event.target.value)}
            fullWidth
            size="small"
            autoComplete="off"
            autoFocus
            required
            slotProps={{
              htmlInput: {
                readOnly: pending,
                'aria-disabled': pending,
                'aria-describedby': errorText === undefined ? undefined : errorId,
                'data-testid': 'delete-exercise-input',
              },
            }}
            sx={{ mt: 2 }}
          />
          {errorText !== undefined && (
            <Typography
              id={errorId}
              role="alert"
              data-testid="delete-exercise-error"
              component="div"
              sx={{ fontSize: 13, mt: 1.5, display: 'flex', gap: 1, alignItems: 'flex-start' }}
            >
              <FontAwesomeIcon
                icon={faCircleExclamation}
                aria-hidden="true"
                style={{ marginTop: 3 }}
              />
              <span>
                <strong>The exercise was not deleted.</strong> {errorText}
              </span>
            </Typography>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <CobraLinkButton type="button" onClick={close} aria-disabled={pending} sx={PENDING_SX}>
            Cancel
          </CobraLinkButton>
          <CobraDeleteButton
            type="submit"
            startIcon={<FontAwesomeIcon icon={faTrash} aria-hidden="true" />}
            disabled={!matches}
            aria-disabled={pending}
            aria-busy={pending}
            sx={PENDING_SX}
            data-testid="delete-exercise-confirm"
          >
            {pending ? 'Deleting…' : 'Delete'}
          </CobraDeleteButton>
        </DialogActions>
      </form>
    </Dialog>
  )
}
