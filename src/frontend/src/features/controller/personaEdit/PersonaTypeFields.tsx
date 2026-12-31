/**
 * features/controller/personaEdit/PersonaTypeFields.tsx
 * ---------------------------------------------------------------------------
 * Persona type and audience size in the EDIT dialog (#1122). STAFF world (COBRA).
 *
 * Both say how an account reads to participants, so they can be put right only until the persona
 * is first used. The staff list does not say whether it has been, so the dialog asks once on
 * opening. Used: both are shown read-only, with the reason. If the question fails, they stay
 * editable: the server refuses the change (409) when it must, and its sentence is shown.
 */

import { useEffect, useState } from 'react'
import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faLock } from '@fortawesome/free-solid-svg-icons'
import type { StaffPersona } from '@/features/personas'
import { CobraTextField } from '@/theme/styledComponents'
import { AUDIENCE_BAND_OPTIONS, PERSONA_TYPE_OPTIONS } from './personaCreateForm'
import { getPersonaUsed } from './personaEditService'
import { STAFF_FIELD_SX } from './personaEditStyles'
import type { PersonaEditDraft } from './types'

type TypeDraft = Pick<PersonaEditDraft, 'personaType' | 'audienceBand'>

export interface PersonaTypeFieldsProps {
  readonly persona: Pick<StaffPersona, 'id'>
  readonly draft: TypeDraft
  readonly disabled: boolean
  readonly onChange: (change: Partial<TypeDraft>) => void
}

const LOCKED_REASON = 'Read-only: this persona has already been used.'

interface Option { readonly value: string; readonly label: string }

interface ChoiceProps {
  readonly label: string
  readonly testId: string
  readonly help: string
  readonly value: string
  readonly options: readonly Option[]
  readonly used: boolean | undefined
  readonly disabled: boolean
  readonly onChoose: (value: string) => void
}

function Choice({
  label, testId, help, value, options, used, disabled, onChoose,
}: ChoiceProps) {
  if (used === true) {
    return (
      <CobraTextField
        label={label}
        size="small"
        sx={STAFF_FIELD_SX}
        fullWidth
        value={options.find(option => option.value === value)?.label ?? value}
        helperText={LOCKED_REASON}
        slotProps={{
          input: {
            readOnly: true,
            startAdornment: (
              <Box component="span" sx={{ mr: 1, display: 'inline-flex' }}>
                <FontAwesomeIcon icon={faLock} aria-hidden />
              </Box>
            ),
          },
          htmlInput: { 'data-testid': testId },
        }}
      />
    )
  }
  return (
    <CobraTextField
      label={label}
      select
      size="small"
      sx={STAFF_FIELD_SX}
      fullWidth
      disabled={disabled || used === undefined}
      value={value}
      onChange={event => onChoose(event.target.value)}
      helperText={used === undefined ? 'Checking whether this can still change…' : help}
      slotProps={{
        inputLabel: { shrink: true },
        select: { native: true },
        htmlInput: { 'data-testid': testId },
      }}
    >
      {options.map(option => (
        <option key={option.value} value={option.value}>{option.label}</option>
      ))}
    </CobraTextField>
  )
}

export function PersonaTypeFields({ persona, draft, disabled, onChange }: PersonaTypeFieldsProps) {
  // `undefined` while asking.
  const [used, setUsed] = useState<boolean | undefined>(undefined)
  useEffect(() => {
    let current = true
    getPersonaUsed(persona.id).then(
      answer => { if (current) setUsed(answer) },
      () => { if (current) setUsed(false) },
    )
    return () => { current = false }
  }, [persona.id])

  return (
    <>
      <Choice
        label="Persona type"
        testId="persona-edit-type"
        help="What kind of account this is. You can change it only until the persona is first used."
        value={draft.personaType}
        options={PERSONA_TYPE_OPTIONS}
        used={used}
        disabled={disabled}
        onChoose={value => {
          const chosen = PERSONA_TYPE_OPTIONS.find(option => option.value === value)
          if (chosen !== undefined) onChange({ personaType: chosen.value })
        }}
      />
      <Choice
        label="Audience size"
        testId="persona-edit-band"
        help="How big the account's following reads. Fixed once the persona is first used."
        value={draft.audienceBand}
        options={AUDIENCE_BAND_OPTIONS}
        used={used}
        disabled={disabled}
        onChoose={value => {
          const chosen = AUDIENCE_BAND_OPTIONS.find(option => option.value === value)
          if (chosen !== undefined) onChange({ audienceBand: chosen.value })
        }}
      />
    </>
  )
}
