/**
 * features/controller/runSheet/FireReserveDialog.tsx
 * ---------------------------------------------------------------------------
 * "Fire this Reserve item?" (#681). A back-pocket item is not on the timeline, so firing one is
 * always a decision and always asks first (the one exception to "no confirmation on Fire"). STAFF
 * world: a COBRA dialog, one instance owned by the panel so the row's Fire button and the F key
 * share it. Cancel / Esc change nothing; the confirm button takes focus.
 *
 * It is portalled, but React events still bubble up the COMPONENT tree into the run sheet's
 * shortcut handler, so plain key presses stop here.
 */

import { useId } from 'react'
import { Dialog, DialogActions, DialogContent, DialogTitle, Typography } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faBolt } from '@fortawesome/free-solid-svg-icons'
import CobraStyles from '@/theme/CobraStyles'
import { CobraLinkButton, CobraPrimaryButton } from '@/theme/styledComponents'
import { COARSE_TARGET_SX } from '../consoleTouch'
import { MESSAGES } from './injectMessages'

export interface FireReserveDialogProps {
  readonly title: string
  /** Why firing is unavailable now ("World frozen": it can start while the dialog is open). */
  readonly disabledReason: string | undefined
  readonly onCancel: () => void
  readonly onConfirm: () => void
}

export function FireReserveDialog({ title, disabledReason, onCancel, onConfirm }: FireReserveDialogProps) {
  const titleId = useId()
  const bodyId = useId()
  return (
    <Dialog
      open
      onClose={onCancel}
      onKeyDown={event => {
        if (!event.ctrlKey && !event.metaKey && !event.altKey) event.stopPropagation()
      }}
      maxWidth="xs"
      fullWidth
      transitionDuration={0}
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      data-testid="fire-reserve-dialog"
    >
      <DialogTitle
        id={titleId}
        sx={{ display: 'flex', alignItems: 'center', gap: 1, fontSize: 18, fontWeight: 700 }}
      >
        <FontAwesomeIcon icon={faBolt} aria-hidden />
        {`Fire "${title}" now?`}
      </DialogTitle>
      <DialogContent sx={{ padding: CobraStyles.Padding.DialogContent }}>
        <Typography id={bodyId} variant="body2">
          {disabledReason
            ? `Fire is unavailable: ${disabledReason}`
            : MESSAGES.fireReserveConfirm}
        </Typography>
      </DialogContent>
      <DialogActions sx={{ padding: CobraStyles.Padding.DialogContent, gap: 1 }}>
        <CobraLinkButton onClick={onCancel} data-testid="fire-reserve-cancel" sx={COARSE_TARGET_SX}>
          Cancel
        </CobraLinkButton>
        <CobraPrimaryButton
          autoFocus
          disabled={disabledReason !== undefined}
          onClick={onConfirm}
          data-testid="fire-reserve-confirm"
          sx={COARSE_TARGET_SX}
        >
          Fire
        </CobraPrimaryButton>
      </DialogActions>
    </Dialog>
  )
}
