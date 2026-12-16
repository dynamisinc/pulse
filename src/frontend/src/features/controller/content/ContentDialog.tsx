/**
 * features/controller/content/ContentDialog.tsx
 * ---------------------------------------------------------------------------
 * The one dialog frame the authoring seam's confirmations share (publish, schedule, revise,
 * retract, restore, delete). STAFF world: MUI `Dialog` under the COBRA theme, COBRA buttons,
 * FontAwesome icon, MUI 9 `sx`-only.
 *
 * Every dialog here is THE one explicit confirmation of its action: its primary button performs
 * it, Cancel / Esc change nothing, and a failed call is shown inline (role="alert") with the dialog
 * kept open so the controller can fix and retry. It is mounted only while open (no exit
 * transition left behind). A destructive primary uses the COBRA delete button.
 */

import { useId, type FormEvent, type ReactNode } from 'react'
import { Box, Dialog, DialogActions, DialogContent, DialogTitle } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import type { IconDefinition } from '@fortawesome/fontawesome-svg-core'
import { faCircleExclamation } from '@fortawesome/free-solid-svg-icons'
import CobraStyles from '@/theme/CobraStyles'
import { CobraDeleteButton, CobraLinkButton, CobraPrimaryButton } from '@/theme/styledComponents'
import { staffFocusScopeProps } from '@/theme/focusRing'
import { COARSE_TARGET_SX } from '../consoleTouch'

export interface ContentDialogProps {
  readonly testId: string
  readonly title: string
  readonly icon: IconDefinition
  readonly children: ReactNode
  /** The primary button's text: names the action ("Publish now", "Retract"). */
  readonly confirmLabel: string
  readonly confirmIcon?: IconDefinition
  readonly destructive?: boolean
  /** Disables the primary (e.g. type-to-confirm not matched, a field invalid). */
  readonly confirmDisabled?: boolean
  readonly busy: boolean
  /** Server / validation messages for the last attempt. */
  readonly errors: readonly string[]
  readonly onConfirm: () => void
  readonly onCancel: () => void
  readonly maxWidth?: 'xs' | 'sm' | 'md'
}

export function ContentDialog({
  testId,
  title,
  icon,
  children,
  confirmLabel,
  confirmIcon,
  destructive = false,
  confirmDisabled = false,
  busy,
  errors,
  onConfirm,
  onCancel,
  maxWidth = 'sm',
}: ContentDialogProps) {
  const titleId = useId()
  const Confirm = destructive ? CobraDeleteButton : CobraPrimaryButton
  const submit = (event: FormEvent): void => {
    event.preventDefault()
    if (!busy && !confirmDisabled) onConfirm()
  }
  return (
    <Dialog
      open
      onClose={busy ? undefined : onCancel}
      maxWidth={maxWidth}
      fullWidth
      transitionDuration={0}
      aria-labelledby={titleId}
      data-testid={testId}
      // A portal, outside the shell frame: its native radios and checkboxes (Publish, Revise)
      // get the staff focus ring through this mark (#932).
      {...staffFocusScopeProps}
    >
      <Box component="form" onSubmit={submit} noValidate>
        <DialogTitle id={titleId} sx={{ display: 'flex', alignItems: 'center', gap: 1, fontSize: 18, fontWeight: 700 }}>
          <FontAwesomeIcon icon={icon} aria-hidden="true" />
          {title}
        </DialogTitle>
        <DialogContent sx={{ padding: CobraStyles.Padding.DialogContent, display: 'flex', flexDirection: 'column', gap: 1.5 }}>
          {children}
          {errors.length > 0 ? (
            <Box
              role="alert"
              data-testid={`${testId}-errors`}
              sx={{ display: 'flex', gap: 1, alignItems: 'flex-start', fontSize: 13, color: 'text.primary' }}
            >
              <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" style={{ marginTop: 3, color: '#c11b17' }} />
              <Box component="ul" sx={{ m: 0, pl: 0, listStyle: 'none' }}>
                {errors.map(message => <li key={message}>{message}</li>)}
              </Box>
            </Box>
          ) : null}
        </DialogContent>
        <DialogActions sx={{ padding: CobraStyles.Padding.DialogContent, gap: 1 }}>
          <CobraLinkButton onClick={onCancel} disabled={busy} data-testid={`${testId}-cancel`} sx={COARSE_TARGET_SX}>
            Cancel
          </CobraLinkButton>
          <Confirm
            type="submit"
            disabled={busy || confirmDisabled}
            startIcon={confirmIcon ? <FontAwesomeIcon icon={confirmIcon} aria-hidden="true" /> : undefined}
            data-testid={`${testId}-confirm`}
            sx={COARSE_TARGET_SX}
          >
            {busy ? 'Working…' : confirmLabel}
          </Confirm>
        </DialogActions>
      </Box>
    </Dialog>
  )
}
