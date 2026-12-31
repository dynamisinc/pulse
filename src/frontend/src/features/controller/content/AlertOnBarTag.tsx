/**
 * features/controller/content/AlertOnBarTag.tsx
 * ---------------------------------------------------------------------------
 * Marks an item whose alert is on the participants' alert bar now (#1101): icon + words, in the
 * content list and the editor header. STAFF world.
 */

import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faBullhorn } from '@fortawesome/free-solid-svg-icons'

export function AlertOnBarTag() {
  return (
    <Box
      component="span"
      data-testid="alert-on-bar-tag"
      sx={{ fontSize: 12, fontWeight: 700, display: 'inline-flex', gap: 0.5, alignItems: 'center' }}
    >
      <FontAwesomeIcon icon={faBullhorn} aria-hidden="true" />
      Alert on the bar
    </Box>
  )
}
