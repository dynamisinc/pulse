/**
 * features/controller/lifecycle/LifecycleConfirmDialog.tsx
 * ---------------------------------------------------------------------------
 * The plain confirm for the two lifecycle moves that go BACK a step (exercise-build-golive story
 * 07, #580): the controller's **Reopen exercise** and the planner's **Unstage**. Neither wipes
 * anything and both can be reversed, so there is no typed word (End keeps its own, `EndExerciseDialog`).
 * STAFF world: COBRA, FontAwesome only. The error is text with an icon (NFR-001), and the dialog
 * cannot be dismissed while the request is in flight.
 */

import { useId, type ReactNode } from 'react'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCircleExclamation, faRotateLeft } from '@fortawesome/free-solid-svg-icons'
import { Dialog, DialogActions, DialogContent, DialogTitle, Typography } from '@mui/material'
import { CobraPrimaryButton, CobraSecondaryButton } from '@/theme/styledComponents'
import { touchTargetSx, useCoarsePointer } from '../components/confirm'

/** MUI does not style `aria-disabled`: dim the pending control and drop the pointer. */
const PENDING_SX = {
  '&[aria-disabled="true"]': { opacity: 0.6, cursor: 'default' },
} as const

export interface LifecycleConfirmDialogProps {
  readonly title: string
  /** What the move does, in words. */
  readonly children: ReactNode
  readonly confirmLabel: string
  readonly pendingLabel: string
  /** The bold lead-in of a failure, e.g. "The exercise was not reopened." */
  readonly failedLead: string
  readonly pending: boolean
  readonly error: string | undefined
  readonly onConfirm: () => void
  readonly onCancel: () => void
  readonly 'data-testid': string
}

export function LifecycleConfirmDialog({
  title,
  children,
  confirmLabel,
  pendingLabel,
  failedLead,
  pending,
  error,
  onConfirm,
  onCancel,
  'data-testid': testId,
}: LifecycleConfirmDialogProps) {
  const titleId = useId()
  const bodyId = useId()
  const buttonSx = useCoarsePointer() ? { ...PENDING_SX, ...touchTargetSx } : PENDING_SX

  const cancel = () => {
    if (!pending) onCancel()
  }
  const confirm = () => {
    if (!pending) onConfirm()
  }

  return (
    <Dialog
      open
      onClose={cancel}
      maxWidth="xs"
      fullWidth
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      data-testid={testId}
    >
      <DialogTitle id={titleId} sx={{ fontSize: 15, fontWeight: 800 }}>
        {title}
      </DialogTitle>
      <DialogContent>
        <Typography id={bodyId} component="div" sx={{ fontSize: 13, lineHeight: 1.5 }}>
          {children}
        </Typography>
        {error !== undefined && (
          <Typography
            role="alert"
            component="div"
            data-testid={`${testId}-error`}
            sx={{ fontSize: 13, mt: 1.5, display: 'flex', gap: 1, alignItems: 'flex-start' }}
          >
            <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" style={{ marginTop: 3 }} />
            <span>
              <strong>{failedLead}</strong> {error}
            </span>
          </Typography>
        )}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <CobraSecondaryButton onClick={cancel} autoFocus aria-disabled={pending} sx={buttonSx}>
          Cancel
        </CobraSecondaryButton>
        <CobraPrimaryButton
          startIcon={<FontAwesomeIcon icon={faRotateLeft} aria-hidden="true" />}
          onClick={confirm}
          aria-disabled={pending}
          aria-busy={pending}
          sx={buttonSx}
          data-testid={`${testId}-confirm`}
        >
          {pending ? pendingLabel : confirmLabel}
        </CobraPrimaryButton>
      </DialogActions>
    </Dialog>
  )
}
