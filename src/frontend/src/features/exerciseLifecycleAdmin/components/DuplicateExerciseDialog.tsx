/**
 * features/exerciseLifecycleAdmin/components/DuplicateExerciseDialog.tsx
 * ---------------------------------------------------------------------------
 * The DUPLICATE row action's dialog (#76): makes a new exercise in Build from the prepared part of
 * this one, to run it again. It says what comes along and what stays behind before, and what was
 * copied after, because a planner has to know what is left to do. The original is never changed.
 *
 * Same pending and refusal behaviour as `RenameExerciseDialog`.
 *
 * World: STAFF (COBRA). FontAwesome only; MUI 9 `sx`-only system props.
 */

import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { Box, Dialog, DialogActions, DialogContent, DialogTitle, Typography } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCircleCheck, faCircleExclamation, faCopy } from '@fortawesome/free-solid-svg-icons'
import { CobraLinkButton, CobraPrimaryButton, CobraTextField } from '@/theme/styledComponents'
import { useDuplicateExercise } from '../hooks/useExerciseRowActions'
import { MAX_NAME_LENGTH, isExerciseNotFoundError } from '../services/orgExercisesService'
import type { ExerciseCopySummary, OrgExercise } from '../types'

const PENDING_SX = {
  '&[aria-disabled="true"]': { opacity: 0.6, cursor: 'default' },
} as const

const TEXT_SX = { fontSize: 13, lineHeight: 1.5 } as const

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** What the planner has to look at in the copy, one sentence each. */
function leftToDo(copied: ExerciseCopySummary): string[] {
  return [
    ...(copied.runSheetItemsLeftOut > 0
      ? [`${count(copied.runSheetItemsLeftOut, 'run sheet item was', 'run sheet items were')} left out. `
        + 'Items that post as a real participant or publish a deleted story are not copied.']
      : []),
    ...(copied.repliesToFix > 0
      ? [`${count(copied.repliesToFix, 'run sheet reply', 'run sheet replies')} answered a post from the `
        + 'earlier run and will now go out as a new post. Check them on the run sheet.']
      : []),
    ...(copied.filesMissing > 0
      ? [`${count(copied.filesMissing, 'picture or file', 'pictures or files')} could not be copied. `
        + 'Upload them again.']
      : []),
  ]
}

export interface DuplicateExerciseDialogProps {
  /** The row being copied. */
  readonly exercise: OrgExercise
  readonly onClose: () => void
}

/** The duplicate dialog. See the module header. */
export function DuplicateExerciseDialog({ exercise, onClose }: DuplicateExerciseDialogProps) {
  const [name, setName] = useState(() => `Copy of ${exercise.name}`.slice(0, MAX_NAME_LENGTH).trimEnd())
  const duplicate = useDuplicateExercise()
  const titleId = useId()
  const errorId = useId()
  const doneRef = useRef<HTMLButtonElement>(null)

  const pending = duplicate.isPending
  const done = duplicate.data
  const trimmed = name.trim()

  // The form, and the button that had focus, are gone: put focus on what is there now.
  useEffect(() => {
    if (done !== undefined) doneRef.current?.focus()
  }, [done])

  const error = duplicate.error
  const errorText = error === null
    ? undefined
    : isExerciseNotFoundError(error)
      ? 'This exercise is no longer in your organization’s list.'
      : (error.serverMessage ?? 'Check the list before you try again.')

  const close = () => {
    if (!pending) onClose()
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (pending || trimmed.length === 0) return
    duplicate.mutate({ exerciseId: exercise.exerciseId, name: trimmed })
  }

  return (
    <Dialog
      open
      onClose={close}
      maxWidth="sm"
      fullWidth
      aria-labelledby={titleId}
      data-testid="duplicate-exercise-dialog"
    >
      {done !== undefined ? (
        <>
          <DialogTitle id={titleId} sx={{ fontSize: 15, fontWeight: 800 }}>
            The copy is ready
          </DialogTitle>
          <DialogContent>
            <Box role="status" data-testid="duplicate-exercise-done" sx={{ ...TEXT_SX, display: 'flex', gap: 1 }}>
              <FontAwesomeIcon icon={faCircleCheck} aria-hidden="true" style={{ marginTop: 3 }} />
              <div>
                <strong>{done.exercise.name}</strong> is in Build with{' '}
                {count(done.copied.personas, 'persona', 'personas')},{' '}
                {count(done.copied.posts, 'opening post', 'opening posts')},{' '}
                {count(done.copied.stories, 'story', 'stories')} and{' '}
                {count(done.copied.runSheetItems, 'run sheet item', 'run sheet items')}. Next, set its
                start time and add its participants.
              </div>
            </Box>
            {leftToDo(done.copied).length > 0 && (
              <Box component="ul" sx={{ ...TEXT_SX, mt: 1.5, mb: 0, pl: 3 }}>
                {leftToDo(done.copied).map(line => <li key={line}>{line}</li>)}
              </Box>
            )}
          </DialogContent>
          <DialogActions sx={{ px: 3, pb: 2 }}>
            <CobraPrimaryButton ref={doneRef} onClick={onClose}>Close</CobraPrimaryButton>
          </DialogActions>
        </>
      ) : (
        <form onSubmit={submit} noValidate>
          <DialogTitle id={titleId} sx={{ fontSize: 15, fontWeight: 800 }}>
            Duplicate the exercise
          </DialogTitle>
          <DialogContent>
            <Typography component="div" sx={TEXT_SX}>
              Makes a new exercise in Build, so you can run{' '}
              <strong data-testid="duplicate-exercise-source">{exercise.name}</strong> again. The
              original keeps its run and is not changed.
            </Typography>
            <Box component="ul" sx={{ ...TEXT_SX, mt: 1, mb: 2, pl: 3 }}>
              <li>
                <strong>Copied:</strong> settings, staff team, personas, opening posts, prepared stories, run sheet
                and staff media.
              </li>
              <li>
                <strong>Not copied:</strong> participants and their sign-ins, and everything posted during the run.
              </li>
            </Box>
            <CobraTextField
              label="Name of the new exercise"
              value={name}
              onChange={event => setName(event.target.value)}
              fullWidth
              size="small"
              autoComplete="off"
              autoFocus
              required
              slotProps={{
                htmlInput: {
                  maxLength: MAX_NAME_LENGTH,
                  readOnly: pending,
                  'aria-disabled': pending,
                  'aria-invalid': errorText !== undefined,
                  'aria-describedby': errorText !== undefined ? errorId : undefined,
                  'data-testid': 'duplicate-exercise-input',
                },
              }}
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
                  <strong>The exercise was not duplicated.</strong> {errorText}
                </span>
              </Typography>
            )}
          </DialogContent>
          <DialogActions sx={{ px: 3, pb: 2 }}>
            <CobraLinkButton type="button" onClick={close} aria-disabled={pending} sx={PENDING_SX}>
              Cancel
            </CobraLinkButton>
            <CobraPrimaryButton
              type="submit"
              startIcon={<FontAwesomeIcon icon={faCopy} aria-hidden="true" />}
              disabled={trimmed.length === 0}
              aria-disabled={pending}
              aria-busy={pending}
              sx={PENDING_SX}
              data-testid="duplicate-exercise-confirm"
            >
              {pending ? 'Duplicating…' : 'Duplicate'}
            </CobraPrimaryButton>
          </DialogActions>
        </form>
      )}
    </Dialog>
  )
}
