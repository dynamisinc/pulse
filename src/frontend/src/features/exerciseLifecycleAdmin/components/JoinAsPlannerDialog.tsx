/**
 * features/exerciseLifecycleAdmin/components/JoinAsPlannerDialog.tsx
 * ---------------------------------------------------------------------------
 * The ADD ME AS PLANNER row action's confirm step (#1130): how an org admin gets into an exercise
 * they are not staff on, or hold another role in. The server records it like any other staff
 * assignment. Same pending and refusal behaviour as `RestoreExerciseDialog`.
 *
 * World: STAFF (COBRA). FontAwesome only; MUI 9 `sx`-only system props.
 */

import { useId } from 'react'
import { Dialog, DialogActions, DialogContent, DialogTitle, Typography } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCircleExclamation, faUserPlus } from '@fortawesome/free-solid-svg-icons'
import { CobraLinkButton, CobraPrimaryButton } from '@/theme/styledComponents'
import { StaffAssignmentError } from '@/features/planner/services/staffAssignmentService'
import type { Enrollment } from '@/features/staff/types'
import { useJoinAsPlanner } from '../hooks/useExerciseRowActions'
import type { OrgExercise } from '../types'

const PENDING_SX = {
  '&[aria-disabled="true"]': { opacity: 0.6, cursor: 'default' },
} as const

export interface JoinAsPlannerDialogProps {
  readonly exercise: OrgExercise
  /** The signed-in org admin's own person. */
  readonly personId: string
  /** The role they hold in the exercise now, if any. */
  readonly current?: Pick<Enrollment, 'role' | 'isLead'>
  /** Closes the dialog. `joined` once they are a planner and the lists have re-read. */
  readonly onClose: (joined: boolean) => void
}

function joinErrorText(error: Error): string {
  if (error instanceof StaffAssignmentError) {
    if (error.code === 'conflicting-enrollment') {
      return 'You are a participant in this exercise, so you cannot also be its planner.'
    }
    if (error.status === 404) return 'This exercise is no longer in your organization’s list.'
    if (error.status === 403) return 'Only an organization admin can do this.'
  }
  return 'Try again.'
}

/** The confirm. See the module header. */
export function JoinAsPlannerDialog({
  exercise,
  personId,
  current,
  onClose,
}: JoinAsPlannerDialogProps) {
  const join = useJoinAsPlanner()
  const titleId = useId()
  const bodyId = useId()
  const pending = join.isPending

  const close = () => {
    if (!pending) onClose(false)
  }

  const confirm = () => {
    if (pending) return
    join.mutate(
      { exerciseId: exercise.exerciseId, personId },
      { onSuccess: () => onClose(true) },
    )
  }

  return (
    <Dialog
      open
      onClose={close}
      maxWidth="xs"
      fullWidth
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      data-testid="join-as-planner-dialog"
    >
      <DialogTitle id={titleId} sx={{ fontSize: 15, fontWeight: 800 }}>
        Add yourself as a planner?
      </DialogTitle>
      <DialogContent>
        <Typography id={bodyId} component="div" sx={{ fontSize: 13, lineHeight: 1.5 }}>
          You join the staff of <strong>{exercise.name}</strong> as a planner. You can then open it,
          change its settings and add other staff.
          {current !== undefined && ` This replaces your ${current.role} role in it.`}
          {current?.isLead === true
            && ' The exercise then has no lead controller until a planner chooses one.'}
        </Typography>
        {join.error !== null && (
          <Typography
            role="alert"
            data-testid="join-as-planner-error"
            component="div"
            sx={{ fontSize: 13, mt: 1.5, display: 'flex', gap: 1, alignItems: 'flex-start' }}
          >
            <FontAwesomeIcon
              icon={faCircleExclamation}
              aria-hidden="true"
              style={{ marginTop: 3 }}
            />
            <span>
              <strong>You were not added.</strong> {joinErrorText(join.error)}
            </span>
          </Typography>
        )}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <CobraLinkButton onClick={close} aria-disabled={pending} sx={PENDING_SX} autoFocus>
          Cancel
        </CobraLinkButton>
        <CobraPrimaryButton
          startIcon={<FontAwesomeIcon icon={faUserPlus} aria-hidden="true" />}
          onClick={confirm}
          aria-disabled={pending}
          aria-busy={pending}
          sx={PENDING_SX}
          data-testid="join-as-planner-confirm"
        >
          {pending ? 'Adding…' : 'Add me as planner'}
        </CobraPrimaryButton>
      </DialogActions>
    </Dialog>
  )
}
