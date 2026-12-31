import type { ReactNode } from 'react'
import { Typography } from '@mui/material'
import { STAFF_COARSE_POINTER_MEDIA, staffShellTokens } from '../staffShellTokens'

/** The word under a toolstrip button. The button's own name says the same to a screen reader. */
export function ToolstripCaption({ children }: { children: ReactNode }) {
  return (
    <Typography
      aria-hidden="true"
      sx={{
        fontSize: 8,
        fontWeight: 700,
        letterSpacing: '.08em',
        color: staffShellTokens.accent.secondaryText,
        textAlign: 'center',
        lineHeight: 1.1,
        [STAFF_COARSE_POINTER_MEDIA]: { fontSize: 9, letterSpacing: '0.04em', mt: '2px' },
      }}
    >
      {children}
    </Typography>
  )
}
