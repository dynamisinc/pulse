/**
 * features/exerciseLifecycleAdmin/components/RestoreExerciseDialog.tsx
 * ---------------------------------------------------------------------------
 * The RESTORE row action's confirm step (#580): takes an archived exercise back to the state it
 * was archived from. Org admin only. Same pending and refusal behaviour as
 * `ArchiveExerciseDialog`; nothing is lost by it, so the main button is not a delete button.
 *
 * World: STAFF (COBRA). FontAwesome only; MUI 9 `sx`-only system props.
 */

import { useId } from 'react'
import { Dialog, DialogActions, DialogContent, DialogTitle, Typography } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCircleExclamation, faRotateLeft } from '@fortawesome/free-solid-svg-icons'
import { CobraLinkButton, CobraPrimaryButton } from '@/theme/styledComponents'
import { useUnarchiveExercise } from '../hooks/useExerciseRowActions'
import { isExerciseNotFoundError, isNotArchivedError } from '../services/orgExercisesService'
import type { OrgExercise } from '../types'

const PENDING_SX = {
  '&[aria-disabled="true"]': { opacity: 0.6, cursor: 'default' },
} as const

export interface RestoreExerciseDialogProps {
  /** The archived row being restored. */
  readonly exercise: OrgExercise
  /** Closes the dialog on Cancel / Esc when nothing is in flight. */
  readonly onClose: () => void
  /**
   * Closes the dialog after a successful restore, once the list has re-read. The
   * control that opened the dialog is gone by then, so the row restores focus
   * itself (`ExerciseRowActions`). Falls back to `onClose` when not given.
   */
  readonly onRestored?: () => void
}

/** The restore confirm. See the module header. */
export function RestoreExerciseDialog({
  exercise,
  onClose,
  onRestored,
}: RestoreExerciseDialogProps) {
  const restore = useUnarchiveExercise()
  const titleId = useId()
  const bodyId = useId()

  const pending = restore.isPending
  const error = restore.error
  const errorText = error === null
    ? undefined
    : isNotArchivedError(error)
      ? 'It is not archived any more.'
      : isExerciseNotFoundError(error)
        ? 'This exercise is no longer in your organization’s list.'
        : (error.serverMessage ?? 'Try again.')

  const close = () => {
    if (!pending) onClose()
  }

  const confirm = () => {
    if (pending) return
    restore.mutate(exercise.exerciseId, { onSuccess: () => (onRestored ?? onClose)() })
  }

  return (
    <Dialog
      open
      onClose={close}
      maxWidth="xs"
      fullWidth
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      data-testid="restore-exercise-dialog"
    >
      <DialogTitle id={titleId} sx={{ fontSize: 15, fontWeight: 800 }}>
        Restore the exercise?
      </DialogTitle>
      <DialogContent>
        <Typography id={bodyId} component="div" sx={{ fontSize: 13, lineHeight: 1.5 }}>
          <strong data-testid="restore-exercise-name">{exercise.name}</strong> goes back
          to the state it was archived from. If it had ended, participants can sign in again to read
          it. It does not start running.
        </Typography>
        {errorText !== undefined && (
          <Typography
            role="alert"
            data-testid="restore-exercise-error"
            component="div"
            sx={{ fontSize: 13, mt: 1.5, display: 'flex', gap: 1, alignItems: 'flex-start' }}
          >
            <FontAwesomeIcon
              icon={faCircleExclamation}
              aria-hidden="true"
              style={{ marginTop: 3 }}
            />
            <span>
              <strong>The exercise was not restored.</strong> {errorText}
            </span>
          </Typography>
        )}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <CobraLinkButton onClick={close} aria-disabled={pending} sx={PENDING_SX} autoFocus>
          Cancel
        </CobraLinkButton>
        <CobraPrimaryButton
          startIcon={<FontAwesomeIcon icon={faRotateLeft} aria-hidden="true" />}
          onClick={confirm}
          aria-disabled={pending}
          aria-busy={pending}
          sx={PENDING_SX}
          data-testid="restore-exercise-confirm"
        >
          {pending ? 'Restoring…' : 'Restore'}
        </CobraPrimaryButton>
      </DialogActions>
    </Dialog>
  )
}
