/**
 * features/controller/components/DiscardDialog.tsx
 * ---------------------------------------------------------------------------
 * "You typed something; close anyway?" for the two places Esc used to throw work away without a
 * word: the persona dock and the run-sheet editor. Keep writing is the default. STAFF world.
 */
import { Dialog, DialogActions, DialogContent, DialogTitle } from '@mui/material'
import { CobraDeleteButton, CobraLinkButton } from '@/theme/styledComponents'

export interface DiscardDialogProps {
  readonly title: string
  readonly onKeep: () => void
  readonly onDiscard: () => void
}

export function DiscardDialog({ title, onKeep, onDiscard }: DiscardDialogProps) {
  return (
    <Dialog
      open
      role="alertdialog"
      maxWidth="xs"
      fullWidth
      onClose={onKeep}
      aria-labelledby="discard-title"
      aria-describedby="discard-body"
      data-testid="discard-dialog"
    >
      <DialogTitle id="discard-title" sx={{ fontSize: 16, fontWeight: 700 }}>{title}</DialogTitle>
      <DialogContent id="discard-body" sx={{ fontSize: 14 }}>
        What you typed has not been saved or sent. Closing throws it away.
      </DialogContent>
      <DialogActions sx={{ padding: '8px 20px 16px', gap: 1 }}>
        <CobraLinkButton type="button" autoFocus onClick={onKeep}>Keep writing</CobraLinkButton>
        <CobraDeleteButton type="button" onClick={onDiscard}>Discard</CobraDeleteButton>
      </DialogActions>
    </Dialog>
  )
}
