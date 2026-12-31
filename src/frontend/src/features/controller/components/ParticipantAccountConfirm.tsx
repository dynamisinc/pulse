/**
 * features/controller/components/ParticipantAccountConfirm.tsx
 * ---------------------------------------------------------------------------
 * The extra step before staff write as a REAL participant (#1102): it names the person and asks
 * for a tick. Shown by the persona composer and by the run-sheet editor, only when the chosen
 * persona is a participant's own account. The server refuses the write without it.
 *
 * It takes its colours from where it stands (light composer, dark run sheet), so both keep their
 * own contrast. Meaning is in the words and the icon, never in colour alone.
 *
 * World: STAFF. FontAwesome only; MUI 9 `sx`-only system props.
 */

import { useId } from 'react'
import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faUserShield } from '@fortawesome/free-solid-svg-icons'

export interface ParticipantAccountConfirmProps {
  /** The participant's display name, as players see it. */
  readonly displayName: string
  readonly checked: boolean
  readonly disabled?: boolean
  readonly onChange: (checked: boolean) => void
}

export function ParticipantAccountConfirm({
  displayName,
  checked,
  disabled = false,
  onChange,
}: ParticipantAccountConfirmProps) {
  const noteId = useId()
  return (
    <Box
      data-testid="participant-account-confirm"
      sx={{
        display: 'flex',
        alignItems: 'flex-start',
        gap: 1,
        padding: '8px',
        fontSize: 12,
        border: '2px solid currentColor',
        borderRadius: '4px',
      }}
    >
      <Box component="span" sx={{ mt: '2px' }}>
        <FontAwesomeIcon icon={faUserShield} aria-hidden="true" />
      </Box>
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.5, minWidth: 0 }}>
        <span id={noteId}>
          <strong>{displayName} is a real participant.</strong> Players will take this as something
          they wrote.
        </span>
        <Box
          component="label"
          sx={{ display: 'flex', alignItems: 'center', gap: 0.75, minHeight: 24, fontWeight: 700 }}
        >
          <input
            type="checkbox"
            checked={checked}
            disabled={disabled}
            aria-describedby={noteId}
            onChange={event => onChange(event.target.checked)}
          />
          Post as {displayName}
        </Box>
      </Box>
    </Box>
  )
}
