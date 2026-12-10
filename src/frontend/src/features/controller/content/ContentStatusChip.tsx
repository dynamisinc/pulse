/**
 * features/controller/content/ContentStatusChip.tsx
 * ---------------------------------------------------------------------------
 * A content item's lifecycle status: ICON + TEXT + colour, never colour alone (NFR-001).
 * STAFF world (the COBRA light palette; the word stays in `text.primary`).
 */

import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import type { ContentStatus } from '@/features/channels/contract'
import { STATUS_TONES } from './contentVocabulary'

export interface ContentStatusChipProps {
  readonly status: ContentStatus
}

export function ContentStatusChip({ status }: ContentStatusChipProps) {
  const tone = STATUS_TONES[status]
  return (
    <Box
      component="span"
      data-testid="content-status-chip"
      data-status={status}
      sx={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 0.5,
        px: 0.875,
        py: '1px',
        fontSize: 12,
        fontWeight: 700,
        color: 'text.primary',
        border: `1px solid ${tone.color}`,
        borderRadius: '999px',
        whiteSpace: 'nowrap',
      }}
    >
      <FontAwesomeIcon icon={tone.icon} color={tone.color} aria-hidden="true" data-testid="content-status-icon" />
      <span data-testid="content-status-text">{tone.label}</span>
    </Box>
  )
}
