/**
 * features/controller/personaEdit/PersonaHistoryButton.tsx
 * ---------------------------------------------------------------------------
 * The "History" action that opens {@link PersonaHistoryDialog} (persona-management story 04, #56).
 * STAFF world (COBRA). Self-contained: owns the open state, so the planner Personas panel row and
 * the persona edit dialog mount it identically. Focus returns to this button on close (the dialog's
 * own restore). Render it only for a session that may author content; the server is the real gate.
 */

import { useState } from 'react'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faClockRotateLeft } from '@fortawesome/free-solid-svg-icons'
import type { StaffPersona } from '@/features/personas'
import { CobraSecondaryButton } from '@/theme/styledComponents'
import { PersonaHistoryDialog } from './PersonaHistoryDialog'

export interface PersonaHistoryButtonProps {
  readonly persona: Pick<StaffPersona, 'id' | 'displayName' | 'handle' | 'archived' | 'heldByParticipant'>
}

export function PersonaHistoryButton({ persona }: PersonaHistoryButtonProps) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <CobraSecondaryButton
        size="small"
        aria-label={`History for ${persona.displayName}`}
        data-testid={`persona-row-history-${persona.id}`}
        onClick={() => setOpen(true)}
        startIcon={<FontAwesomeIcon icon={faClockRotateLeft} />}
        sx={{ fontSize: 12 }}
      >
        History
      </CobraSecondaryButton>
      <PersonaHistoryDialog persona={persona} open={open} onClose={() => setOpen(false)} />
    </>
  )
}
