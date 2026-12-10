/**
 * features/controller/content/ContentPreviewPane.tsx
 * ---------------------------------------------------------------------------
 * "Preview as participant" for one content item (story 17, COR-041): the STAFF-world frame around
 * `ParticipantContentPreview`. A labelled strip ("PREVIEW AS PARTICIPANT, READ-ONLY") in COBRA
 * chrome, then a neutral mat holding the participant render. The staff chrome never restyles the
 * render (it is a participant skin scope with its own explicit fonts and colours) and the skin
 * never
 * leaks out (its variables live on its own subtree). The render comes from the server's `/preview`
 * (the participant DTO: no origin, no wall clock, no staff fields), keyed by the item's `version`
 * so
 * a save refreshes it. A load failure shows a calm message in the pane, never a crash.
 */

import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCircleExclamation, faEye, faXmark } from '@fortawesome/free-solid-svg-icons'
import { CobraSecondaryButton } from '@/theme/styledComponents'
import { COARSE_TARGET_SX } from '../consoleTouch'
import { ParticipantContentPreview } from './ParticipantContentPreview'
import { useContentOutlets, useContentPreview } from './useContentData'

export interface ContentPreviewPaneProps {
  readonly itemId: string
  /** The item's version: a save changes it, which re-reads the preview. */
  readonly version: number
  readonly onClose: () => void
}

export function ContentPreviewPane({ itemId, version, onClose }: ContentPreviewPaneProps) {
  const preview = useContentPreview(itemId, version)
  const outlets = useContentOutlets()
  const overrides = preview.data
    ? outlets.data?.find(outlet => outlet.id === preview.data.outlet.id)?.skinOverrides ?? null
    : null

  return (
    <Box
      component="section"
      aria-label="Preview as participant (read-only)"
      data-testid="content-preview-pane"
      sx={{ border: '1px solid', borderColor: 'divider', borderRadius: '8px', overflow: 'hidden', bgcolor: 'background.paper' }}
    >
      <Box
        data-testid="content-preview-bar"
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
        <Box component="span" sx={{ flex: 1 }}>PREVIEW AS PARTICIPANT, READ-ONLY</Box>
        <CobraSecondaryButton
          size="small"
          onClick={onClose}
          startIcon={<FontAwesomeIcon icon={faXmark} aria-hidden="true" />}
          data-testid="content-preview-close"
          sx={COARSE_TARGET_SX}
        >
          Close preview
        </CobraSecondaryButton>
      </Box>
      <Box sx={{ p: 1.5, bgcolor: 'grey.200', maxHeight: '70vh', overflow: 'auto' }}>
        {preview.isPending ? (
          <Box role="status" sx={{ fontSize: 13 }}>Loading preview…</Box>
        ) : preview.isError || !preview.data ? (
          <Box role="alert" data-testid="content-preview-error" sx={{ fontSize: 13, display: 'flex', gap: 1, alignItems: 'center' }}>
            <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" />
            The preview could not be loaded. Try again in a moment.
          </Box>
        ) : (
          <ParticipantContentPreview preview={preview.data} skinOverrides={overrides} />
        )}
      </Box>
    </Box>
  )
}
