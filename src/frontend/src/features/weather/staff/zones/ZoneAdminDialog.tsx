/**
 * features/weather/staff/zones/ZoneAdminDialog.tsx
 * ---------------------------------------------------------------------------
 * The zone admin in a dialog, so a controller can reach it "without leaving the console"
 * (weather-source story 13, Placement): the product and forecast editors open it from their
 * "add a zone first" prompt. STAFF world: MUI `Dialog` under the COBRA theme (the console mounts
 * it), COBRA button, staff focus scope for the plain controls inside. Esc and Close dismiss it.
 */

import { useId } from 'react'
import { Box, Dialog, DialogActions, DialogContent, DialogTitle } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faMapLocationDot, faXmark } from '@fortawesome/free-solid-svg-icons'
import CobraStyles from '@/theme/CobraStyles'
import { staffFocusScopeProps } from '@/theme/focusRing'
import { ContentButton } from '@/features/controller/content/ContentButton'
import { ZoneAdminPanel } from './ZoneAdminPanel'

export interface ZoneAdminDialogProps {
  readonly onClose: () => void
}

export function ZoneAdminDialog({ onClose }: ZoneAdminDialogProps) {
  const titleId = useId()
  return (
    <Dialog
      open
      onClose={onClose}
      maxWidth="md"
      fullWidth
      transitionDuration={0}
      aria-labelledby={titleId}
      data-testid="zone-admin-dialog"
      {...staffFocusScopeProps}
    >
      <DialogTitle id={titleId} sx={{ display: 'flex', alignItems: 'center', gap: 1, fontSize: 18, fontWeight: 700 }}>
        <FontAwesomeIcon icon={faMapLocationDot} aria-hidden="true" />
        Manage weather zones
      </DialogTitle>
      <DialogContent sx={{ padding: CobraStyles.Padding.DialogContent }}>
        <ZoneAdminPanel />
      </DialogContent>
      <DialogActions sx={{ padding: CobraStyles.Padding.DialogContent }}>
        <Box sx={{ display: 'flex', gap: 1 }}>
          <ContentButton label="Close" icon={faXmark} testId="zone-admin-close" onClick={onClose} />
        </Box>
      </DialogActions>
    </Dialog>
  )
}
