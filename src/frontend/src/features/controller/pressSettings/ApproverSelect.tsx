/**
 * features/controller/pressSettings/ApproverSelect.tsx
 * ---------------------------------------------------------------------------
 * The approver picker: the two participant roles story 06 can route to, then every persona of the
 * exercise (whoever plays it approves). A native select, so it is keyboard-operable as is. STAFF.
 */

import { CobraTextField } from '@/theme/styledComponents'
import { ROLE_LABELS } from './pressSettingsModel'
import { APPROVER_ROLES, type ApproverRole, type PressApproverRoute } from './pressSettingsTypes'

export interface PersonaOption {
  readonly id: string
  readonly displayName: string
  readonly handle: string
}

interface ApproverSelectProps {
  readonly id: string
  readonly label: string
  readonly value: PressApproverRoute | null
  readonly personas: readonly PersonaOption[]
  readonly disabled?: boolean
  /** The id of the message saying what is wrong; marks the select invalid. */
  readonly errorId?: string
  /** What to call a saved persona that is not in `personas`. */
  readonly missingLabel?: string
  readonly onChange: (value: PressApproverRoute | null) => void
}

function encode(route: PressApproverRoute | null): string {
  if (!route) return ''
  return route.role ? `role:${route.role}` : `persona:${route.personaId}`
}

function decode(value: string): PressApproverRoute | null {
  if (value.startsWith('role:')) {
    return { role: value.slice(5) as ApproverRole, personaId: null }
  }
  return value.startsWith('persona:') ? { role: null, personaId: value.slice(8) } : null
}

export function ApproverSelect({
  id, label, value, personas, disabled, errorId, missingLabel, onChange,
}: ApproverSelectProps) {
  const missing = value?.personaId && !personas.some(persona => persona.id === value.personaId)
  return (
    <CobraTextField
      id={id}
      label={label}
      select
      size="small"
      fullWidth
      disabled={disabled}
      value={encode(value)}
      onChange={event => onChange(decode(event.target.value))}
      error={errorId !== undefined}
      slotProps={{
        select: { native: true },
        inputLabel: { shrink: true },
        htmlInput: { 'aria-describedby': errorId },
      }}
    >
      <option value="">Not set</option>
      <optgroup label="Participant role">
        {APPROVER_ROLES.map(role => (
          <option key={role} value={`role:${role}`}>{ROLE_LABELS[role]}</option>
        ))}
      </optgroup>
      <optgroup label="Persona">
        {personas.map(persona => (
          <option key={persona.id} value={`persona:${persona.id}`}>
            {`${persona.displayName} (@${persona.handle})`}
          </option>
        ))}
        {missing ? (
          <option value={`persona:${value.personaId}`}>
            {missingLabel ?? 'Persona not in the cast list'}
          </option>
        ) : null}
      </optgroup>
    </CobraTextField>
  )
}
