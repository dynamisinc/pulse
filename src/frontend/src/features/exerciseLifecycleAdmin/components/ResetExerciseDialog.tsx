/**
 * features/exerciseLifecycleAdmin/components/ResetExerciseDialog.tsx
 * ---------------------------------------------------------------------------
 * The RESET row action's dialog (#580): takes an exercise that ended, or that is staged, back to
 * Build without its run, so that the same people can run it again. The run is gone for good, so the
 * dialog counts first what would go, says how to keep it (print the report, or duplicate instead)
 * and asks for the exercise's name. The server makes the same comparison and is the authority.
 *
 * Same pending and refusal behaviour as `DeleteExerciseDialog`; the row stays, so the outcome is
 * shown here.
 *
 * World: STAFF (COBRA). FontAwesome only; MUI 9 `sx`-only system props.
 */

import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { Box, Dialog, DialogActions, DialogContent, DialogTitle, Typography } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faCircleCheck,
  faCircleExclamation,
  faClockRotateLeft,
} from '@fortawesome/free-solid-svg-icons'
import {
  CobraDeleteButton,
  CobraLinkButton,
  CobraPrimaryButton,
  CobraTextField,
} from '@/theme/styledComponents'
import { useExerciseResetPreview, useResetExercise } from '../hooks/useExerciseRowActions'
import {
  isExerciseNotFoundError,
  isExerciseBusyError,
  isNotResettableError,
  isOutcomeUnknownError,
  type OrgExerciseError,
} from '../services/orgExercisesService'
import type { ExerciseResetSummary, OrgExercise } from '../types'
import { isCompletedStatus } from './exerciseRowStatus'

const PENDING_SX = {
  '&[aria-disabled="true"]': { opacity: 0.6, cursor: 'default' },
} as const

const TEXT_SX = { fontSize: 13, lineHeight: 1.5 } as const

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

function removedText(removed: ExerciseResetSummary): string {
  return `${count(removed.posts, 'post', 'posts')}, `
    + `${count(removed.messages, 'direct message', 'direct messages')}, `
    + `${count(removed.stories, 'story', 'stories')}, `
    + `${count(removed.files, 'participant upload', 'participant uploads')} and `
    + `${count(removed.evaluatorNotes, 'evaluator note', 'evaluator notes')}`
}

function reasonText(error: OrgExerciseError): string {
  if (isNotResettableError(error)) {
    return 'Only an exercise that is staged or has ended can be reset.'
  }
  if (isExerciseBusyError(error)) {
    return 'Something in it was being saved or published just then. Nothing was removed. Try again '
      + 'in a minute.'
  }
  if (isExerciseNotFoundError(error)) {
    return 'This exercise is no longer in your organization’s list.'
  }
  return error.serverMessage ?? 'Check the list before you try again.'
}

export interface ResetExerciseDialogProps {
  /** The staged or completed row being reset. */
  readonly exercise: OrgExercise
  /** Closes the dialog; `true` when the exercise was reset. */
  readonly onClose: (wasReset: boolean) => void
}

/** The count, type-the-name and outcome steps of a reset. See the module header. */
export function ResetExerciseDialog({ exercise, onClose }: ResetExerciseDialogProps) {
  // The row re-reads as Build once the reset is done, so what it was is kept from the start.
  const [hasEnded] = useState(() => isCompletedStatus(exercise.status))
  const [typed, setTyped] = useState('')
  const reset = useResetExercise()
  const done = reset.data
  const preview = useExerciseResetPreview(exercise.exerciseId, done === undefined)
  const titleId = useId()
  const errorId = useId()
  const inputId = useId()
  const doneRef = useRef<HTMLButtonElement>(null)

  const pending = reset.isPending
  const matches = typed.trim() === exercise.name.trim()
  const error = reset.error
  const errorText = error === null ? undefined : reasonText(error)

  // The form, and the button that had focus, are gone: put focus on what is there now.
  useEffect(() => {
    if (done !== undefined) doneRef.current?.focus()
  }, [done])

  const close = () => {
    if (!pending) onClose(done !== undefined)
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (pending || !matches) return
    reset.mutate({ exerciseId: exercise.exerciseId, confirmName: typed })
  }

  return (
    <Dialog
      open
      onClose={close}
      maxWidth="sm"
      fullWidth
      aria-labelledby={titleId}
      data-testid="reset-exercise-dialog"
    >
      {done !== undefined ? (
        <>
          <DialogTitle id={titleId} sx={{ fontSize: 15, fontWeight: 800 }}>
            The exercise is ready to run again
          </DialogTitle>
          <DialogContent>
            <Box role="status" data-testid="reset-exercise-done" sx={{ ...TEXT_SX, display: 'flex', gap: 1 }}>
              <FontAwesomeIcon icon={faCircleCheck} aria-hidden="true" style={{ marginTop: 3 }} />
              <div>
                <strong>{done.exercise.name}</strong> is back in Build. Removed:{' '}
                {removedText(done.removed)}. Next, check its start time and stage it.
              </div>
            </Box>
            {done.removed.repliesToFix > 0 && (
              <Typography component="p" sx={{ ...TEXT_SX, mt: 1.5 }}>
                {count(done.removed.repliesToFix, 'run sheet reply', 'run sheet replies')} answered a
                post from the earlier run and will now go out as a new post. Check the run sheet.
              </Typography>
            )}
          </DialogContent>
          <DialogActions sx={{ px: 3, pb: 2 }}>
            <CobraPrimaryButton ref={doneRef} onClick={close}>Close</CobraPrimaryButton>
          </DialogActions>
        </>
      ) : (
        <form onSubmit={submit} noValidate>
          <DialogTitle id={titleId} sx={{ fontSize: 15, fontWeight: 800 }}>
            Reset the exercise?
          </DialogTitle>
          <DialogContent>
            <Typography component="div" sx={TEXT_SX}>
              Takes <strong data-testid="reset-exercise-name">{exercise.name}</strong> back to Build
              and removes everything from its run, for good. Its record for the after-action review
              goes too.
            </Typography>
            <Box component="ul" sx={{ ...TEXT_SX, mt: 1, mb: 1.5, pl: 3 }}>
              <li>
                <strong>Removed:</strong>{' '}
                <span role="status" data-testid="reset-exercise-preview">
                  {preview.data !== undefined
                    ? `${removedText(preview.data.removed)}.`
                    : preview.isError
                      ? 'everything posted during the run, and evaluators’ notes. It could not be '
                        + 'counted just now.'
                      : 'Counting…'}
                </span>
              </li>
              <li>
                <strong>Kept:</strong> participants and their sign-ins
                {preview.data !== undefined && ` (${preview.data.removed.participantsKept})`}, the staff
                team, settings, personas, opening posts, prepared stories, staff media and the run
                sheet, ready to fire again.
              </li>
              <li>Participants are signed out and sign in again with the same details.</li>
            </Box>
            <Typography component="div" sx={TEXT_SX}>
              <strong>To keep this run, cancel and select Duplicate instead.</strong>
              {hasEnded && ' If you only need its record, export the posts first and have a controller '
                + 'print the exercise report. Neither includes evaluators’ notes.'}
            </Typography>
            <CobraTextField
              id={inputId}
              label="Exercise name"
              helperText="Type the exercise’s name to confirm"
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
                  ...(errorText === undefined ? {} : { 'aria-describedby': `${inputId}-helper-text ${errorId}` }),
                  'data-testid': 'reset-exercise-input',
                },
              }}
              sx={{ mt: 2 }}
            />
            {errorText !== undefined && (
              <Typography
                id={errorId}
                role="alert"
                component="div"
                sx={{ fontSize: 13, mt: 1.5, display: 'flex', gap: 1, alignItems: 'flex-start' }}
              >
                <FontAwesomeIcon
                  icon={faCircleExclamation}
                  aria-hidden="true"
                  style={{ marginTop: 3 }}
                />
                <span>
                  {isOutcomeUnknownError(error) ? (
                    <>
                      <strong>The server did not confirm the reset.</strong> The exercise may or may
                      not have been reset. Close this and check its status in the list.
                    </>
                  ) : (
                    <>
                      <strong>The exercise was not reset.</strong> {errorText}
                    </>
                  )}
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
              startIcon={<FontAwesomeIcon icon={faClockRotateLeft} aria-hidden="true" />}
              disabled={!matches}
              aria-disabled={pending}
              aria-busy={pending}
              sx={PENDING_SX}
              data-testid="reset-exercise-confirm"
            >
              {pending ? 'Resetting…' : 'Reset'}
            </CobraDeleteButton>
          </DialogActions>
        </form>
      )}
    </Dialog>
  )
}
