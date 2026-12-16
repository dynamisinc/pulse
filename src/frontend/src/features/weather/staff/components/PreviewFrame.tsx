/**
 * features/weather/staff/components/PreviewFrame.tsx
 * ---------------------------------------------------------------------------
 * The STAFF frame around the editors' live participant preview (weather-source story 11, COR-041).
 * Mirrors the shell's "Preview as participant" pane (`ContentPreviewPane`): a labelled COBRA strip
 * ("PREVIEW AS PARTICIPANT, READ-ONLY") over a neutral mat that holds the participant render.
 *
 * TWO WORLDS. The participant body (`components/preview/*`) styles itself from its own skin scope
 * and sets its own fonts, colours and background, so this frame never restyles it; its variables
 * live on its own subtree, so the skin never leaks into the staff chrome either. Links inside the
 * preview are inert (a click is cancelled), so the staff page never moves. Importing
 * `@/features/weather/skin` registers the Weather Desk tokens, so the preview is skinned even on
 * a route where the weather channel itself has not mounted.
 */

import type { MouseEvent, ReactNode } from 'react'
import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faEye } from '@fortawesome/free-solid-svg-icons'
import '@/features/weather/skin'

export interface PreviewFrameProps {
  readonly children: ReactNode
  readonly testId: string
}

export function PreviewFrame({ children, testId }: PreviewFrameProps) {
  const stopLinks = (event: MouseEvent<HTMLDivElement>): void => {
    if (event.target instanceof Element && event.target.closest('a') !== null) event.preventDefault()
  }
  return (
    <Box
      component="section"
      aria-label="Preview as participant (read-only)"
      data-testid={testId}
      sx={{ border: '1px solid', borderColor: 'divider', borderRadius: '8px', overflow: 'hidden', bgcolor: 'background.paper', minWidth: 0 }}
    >
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          gap: 1,
          px: 1.5,
          py: 1,
          bgcolor: 'background.default',
          borderBottom: '1px solid',
          borderColor: 'divider',
          fontSize: 12,
          fontWeight: 800,
          letterSpacing: '0.05em',
        }}
      >
        <FontAwesomeIcon icon={faEye} aria-hidden="true" />
        PREVIEW AS PARTICIPANT, READ-ONLY
      </Box>
      <Box sx={{ p: 1.5, bgcolor: 'grey.200', maxHeight: '75vh', overflow: 'auto' }}>
        <div onClickCapture={stopLinks} data-testid={`${testId}-body`}>{children}</div>
      </Box>
    </Box>
  )
}
