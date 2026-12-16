/**
 * features/controller/personaEdit/PersonaCreateButton.tsx
 * ---------------------------------------------------------------------------
 * The "New persona" button + its dialog — the self-contained entry point for persona CREATE
 * (persona-management story 03 + persona-operation story 05, #55). STAFF world (COBRA).
 *
 * Two mount points, one component:
 *   - the console's Ctrl+K persona search (`ControllerConsoleRoute`'s `renderPersonaResults`):
 *     `onCreated` hands the new persona's id back to the palette, which closes and opens the
 *     persona dock — the persona is already the ACTIVE one (`usePersonaCreate` selects it), so
 *     the controller posts as it at once;
 *   - Exercise Settings -> Personas (`PersonasPanel`): `onCreated` just announces the result.
 *
 * GATE. It renders NOTHING unless the session may author content (`useCanEditContent`: planner or
 * controller; an evaluator gets no control at all — absent, never disabled). A read-only
 * session still sees it, like the other console write controls: the server answers 403 and the
 * dialog's staff copy explains it. This hides a control; the server enforces.
 *
 * Focus returns to this button when the dialog closes (a click does not focus a button in Safari).
 */

import { useEffect, useRef, useState } from 'react'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faPlus } from '@fortawesome/free-solid-svg-icons'
import type { StaffPersona } from '@/features/personas'
import { CobraSecondaryButton } from '@/theme/styledComponents'
import { useCanEditContent } from '../access/useCanControl'
import { PersonaCreateDialog } from './PersonaCreateDialog'

export interface PersonaCreateButtonProps {
  /** Called once with the new persona after the server accepted it (before the dialog closes). */
  readonly onCreated?: (created: StaffPersona) => void
  /** Visible label; defaults to "New persona". */
  readonly label?: string
}

/** "New persona" button + create dialog. See the module header. */
export function PersonaCreateButton({ onCreated, label = 'New persona' }: PersonaCreateButtonProps) {
  const canCreate = useCanEditContent()
  const [open, setOpen] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const wasOpenRef = useRef(false)

  useEffect(() => {
    if (wasOpenRef.current && !open) buttonRef.current?.focus()
    wasOpenRef.current = open
  }, [open])

  if (!canCreate) return null

  return (
    <>
      <CobraSecondaryButton
        ref={buttonRef}
        size="small"
        aria-haspopup="dialog"
        data-testid="persona-create-button"
        onClick={() => setOpen(true)}
        startIcon={<FontAwesomeIcon icon={faPlus} />}
        sx={{ paddingLeft: '12px', paddingRight: '12px', fontSize: 12, whiteSpace: 'nowrap' }}
      >
        {label}
      </CobraSecondaryButton>
      <PersonaCreateDialog
        open={open}
        onClose={() => setOpen(false)}
        onCreated={created => onCreated?.(created)}
      />
    </>
  )
}
