/**
 * features/controller/lifecycle/StartExerciseDialog.tsx
 * ---------------------------------------------------------------------------
 * The one-step confirm for **Start exercise** (#1120; exercise-configuration/03 COR-032;
 * NFR-001). STAFF world: COBRA buttons, FontAwesome only, MUI 9 `sx`-only.
 *
 * WHY. StartEx starts the clock for everyone, and the button sits beside Export posts and
 * Exercise report, so a stray click during set-up must not start the exercise. It is lighter
 * than End (no typed word): it names the exercise, says what starts, and Enter on the button
 * that opened it lands on Cancel.
 *
 * AN EARLY START IS SAID. When a scheduled start is set and is still more than
 * {@link EARLY_START_MS} away, the dialog says when it is, in the exercise's own time zone. The
 * schedule is read only while the dialog is open. If it can't be read, nothing is said about it:
 * a failed read must never stop a controller starting on time.
 *
 * A11Y. A modal MUI `Dialog`, labelled by its title and described by its body. Focus lands on
 * **Cancel**. While the request is in flight the controls are `aria-disabled` (not `disabled`,
 * which would drop focus) and Escape / Cancel are ignored. A refusal is text, `role="alert"`.
 * On a coarse pointer the buttons are 44px boxes and Start ignores taps for the first moment
 * (`useArmedConfirm`), as in `EndExerciseDialog`.
 */

import { useId, useState } from 'react'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCircleExclamation, faClock, faPlay } from '@fortawesome/free-solid-svg-icons'
import { Dialog, DialogActions, DialogContent, DialogTitle, Typography } from '@mui/material'
import { CobraPrimaryButton, CobraSecondaryButton } from '@/theme/styledComponents'
import { useExerciseSettings } from '@/features/planner/hooks/useExerciseSettings'
import {
  ARMING_SX,
  CONFIRM_GAP_PX,
  touchTargetSx,
  useArmedConfirm,
  useCoarsePointer,
} from '../components/confirm'
import { earlyStartText } from './earlyStart'

/** MUI does not style `aria-disabled`: dim the pending control and drop the pointer. */
const PENDING_SX = {
  '&[aria-disabled="true"]': { opacity: 0.6, cursor: 'default' },
} as const

export interface StartExerciseDialogProps {
  /** The exercise's INTERNAL name; null until known (the dialog then says "this exercise"). */
  readonly exerciseName: string | null
  /** A request is in flight: not dismissable; the confirm reads "Starting...". */
  readonly pending: boolean
  /** Plain-text reason the last attempt failed; `undefined` when none. */
  readonly error: string | undefined
  readonly onConfirm: () => void
  readonly onCancel: () => void
}

export function StartExerciseDialog({
  exerciseName,
  pending,
  error,
  onConfirm,
  onCancel,
}: StartExerciseDialogProps) {
  const titleId = useId()
  const bodyId = useId()
  // The real time when the dialog opened: the schedule is a real-world time.
  const [openedAt] = useState(() => Date.now())
  const settings = useExerciseSettings().data
  const early = earlyStartText(settings?.scheduledStartAt, settings?.timeZone, openedAt)

  const coarse = useCoarsePointer()
  const { armed, guard } = useArmedConfirm({
    open: true,
    enabled: coarse,
    resetKey: `${String(pending)}|${error ?? ''}`,
  })
  const fire = guard(onConfirm)
  const confirm = () => {
    if (!pending) fire()
  }
  const cancel = () => {
    if (!pending) onCancel()
  }

  return (
    <Dialog
      open
      onClose={cancel}
      maxWidth="xs"
      fullWidth
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      data-testid="start-exercise-dialog"
    >
      <DialogTitle id={titleId} sx={{ fontSize: 15, fontWeight: 800 }}>
        {exerciseName === null ? 'Start this exercise?' : `Start ${exerciseName}?`}
      </DialogTitle>
      <DialogContent>
        <div id={bodyId}>
          <Typography component="div" sx={{ fontSize: 13, lineHeight: 1.5 }}>
            This starts the exercise for everyone in it: the scenario clock runs, scheduled news and
            weather go out at their times, and the AI writes if it is on. Run-sheet items still wait
            for you to fire them. You can pause afterwards, but the clock will have started.
          </Typography>
          {early !== undefined && (
            <Typography
              component="div"
              data-testid="start-exercise-early"
              sx={{ fontSize: 13, mt: 1.5, display: 'flex', gap: 1, fontWeight: 600 }}
            >
              <FontAwesomeIcon icon={faClock} aria-hidden="true" style={{ marginTop: 3 }} />
              <span>The scheduled start is later: {early}.</span>
            </Typography>
          )}
        </div>
        {error !== undefined && (
          <Typography
            role="alert"
            data-testid="start-exercise-error"
            component="div"
            sx={{ fontSize: 13, mt: 1.5, display: 'flex', gap: 1, alignItems: 'flex-start' }}
          >
            <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" style={{ marginTop: 3 }} />
            <span>
              <strong>The exercise was not started.</strong> {error}
            </span>
          </Typography>
        )}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2, gap: coarse ? `${CONFIRM_GAP_PX}px` : undefined }}>
        <CobraSecondaryButton
          onClick={cancel}
          autoFocus
          aria-disabled={pending}
          sx={{ ...PENDING_SX, ...(coarse ? touchTargetSx : {}) }}
          data-testid="start-exercise-cancel"
        >
          Cancel
        </CobraSecondaryButton>
        <CobraPrimaryButton
          startIcon={<FontAwesomeIcon icon={faPlay} aria-hidden="true" />}
          onClick={confirm}
          aria-disabled={pending || !armed}
          aria-busy={pending}
          sx={coarse ? { ...PENDING_SX, ...touchTargetSx, ...ARMING_SX } : PENDING_SX}
          data-testid="start-exercise-confirm"
        >
          {pending ? 'Starting…' : 'Start now'}
        </CobraPrimaryButton>
      </DialogActions>
    </Dialog>
  )
}
