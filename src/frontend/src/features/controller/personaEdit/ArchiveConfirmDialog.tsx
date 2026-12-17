/**
 * features/controller/personaEdit/ArchiveConfirmDialog.tsx
 * ---------------------------------------------------------------------------
 * The confirmation for archiving a persona or a persona template (persona-management story 01,
 * #53; XC-010: archive is soft and restorable). STAFF world: a COBRA dialog (COBRA buttons,
 * FontAwesome, MUI 9 `sx`-only). Presentational: the caller owns the request and passes the
 * words, so the persona flow (Settings -> Personas) and the template flow (Persona library) share
 * one accessible shell.
 *
 * It states WHAT HAPPENS before the staff member agrees (`body`), shows a failed attempt's
 * sentence VERBATIM in a `role="alert"` (e.g. the 409 "This persona is a participant's account
 * and cannot be archived."), keeps focus on Cancel (the safe default), and cannot be dismissed
 * while the request is in flight.
 */

import { useId, type ReactNode } from 'react'
import { Box, Dialog, DialogActions, DialogContent, DialogTitle, Stack, Typography } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faBoxArchive, faTriangleExclamation } from '@fortawesome/free-solid-svg-icons'
import CobraStyles from '@/theme/CobraStyles'
import { CobraLinkButton, CobraPrimaryButton } from '@/theme/styledComponents'
import { swallowConsoleChord } from './consoleChords'

export interface ArchiveConfirmDialogProps {
  readonly open: boolean
  readonly title: string
  /** What happens: a short paragraph or a list. */
  readonly body: ReactNode
  readonly confirmLabel: string
  readonly busy: boolean
  /** The failed attempt's sentence, verbatim; `undefined` for none. */
  readonly error: string | undefined
  readonly onConfirm: () => void
  readonly onCancel: () => void
}

export function ArchiveConfirmDialog({
  open,
  title,
  body,
  confirmLabel,
  busy,
  error,
  onConfirm,
  onCancel,
}: ArchiveConfirmDialogProps) {
  const titleId = useId()
  const bodyId = useId()
  return (
    <Dialog
      open={open}
      onClose={() => {
        if (!busy) onCancel()
      }}
      onKeyDown={event => {
        swallowConsoleChord(event)
      }}
      maxWidth="xs"
      fullWidth
      transitionDuration={0}
      aria-labelledby={titleId}
      aria-describedby={bodyId}
    >
      <DialogTitle id={titleId} sx={{ fontSize: 18, fontWeight: 700 }}>
        {title}
      </DialogTitle>
      <DialogContent sx={{ padding: CobraStyles.Padding.DialogContent }}>
        <Box id={bodyId}>{body}</Box>
        <Box role="alert" data-testid="archive-confirm-error" sx={{ mt: error !== undefined ? 1.5 : 0 }}>
          {error !== undefined ? (
            <Stack
              direction="row"
              sx={{
                alignItems: 'flex-start',
                gap: 1,
                padding: '10px 12px',
                border: '1px solid',
                borderColor: 'notifications.errorText',
                borderRadius: 1,
                color: 'notifications.errorText',
              }}
            >
              <Box component="span" sx={{ mt: '2px' }}>
                <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden />
              </Box>
              <Typography variant="body2">
                <strong>Not archived.</strong>{' '}
                <span data-testid="archive-confirm-error-text">{error}</span>
              </Typography>
            </Stack>
          ) : null}
        </Box>
      </DialogContent>
      <DialogActions sx={{ padding: CobraStyles.Padding.DialogContent, gap: 1 }}>
        <CobraLinkButton autoFocus disabled={busy} onClick={onCancel}>
          Cancel
        </CobraLinkButton>
        <CobraPrimaryButton
          disabled={busy}
          onClick={onConfirm}
          startIcon={<FontAwesomeIcon icon={faBoxArchive} />}
        >
          {busy ? 'Archiving…' : confirmLabel}
        </CobraPrimaryButton>
      </DialogActions>
    </Dialog>
  )
}
