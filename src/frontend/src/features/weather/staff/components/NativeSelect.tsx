/**
 * features/weather/staff/components/NativeSelect.tsx
 * ---------------------------------------------------------------------------
 * A native `<select>` in COBRA clothing (weather-source story 11). STAFF world. Native on purpose:
 * it is keyboard-operable everywhere, announces cleanly to a screen reader, and (as in the news
 * editor's category field) needs no popover. An empty `value` shows the placeholder option.
 */

import type { ReactNode } from 'react'
import { CobraTextField } from '@/theme/styledComponents'

export interface NativeSelectOption {
  readonly value: string
  readonly label: string
}

export interface NativeSelectProps {
  readonly label: string
  readonly value: string
  readonly options: readonly NativeSelectOption[]
  readonly placeholder?: string
  readonly onChange: (value: string) => void
  readonly onBlur?: () => void
  readonly disabled?: boolean
  readonly required?: boolean
  readonly error?: boolean
  readonly helperText?: ReactNode
  readonly testId?: string
}

export function NativeSelect(props: NativeSelectProps) {
  const {
    label, value, options, placeholder, onChange, onBlur, disabled, required, error, helperText,
    testId,
  } = props
  return (
    <CobraTextField
      select
      size="small"
      fullWidth
      label={label}
      value={value}
      required={required}
      disabled={disabled}
      error={error}
      helperText={helperText}
      onChange={event => onChange(event.target.value)}
      onBlur={onBlur}
      slotProps={{
        select: { native: true },
        // An empty native select draws its label over the placeholder unless it is shrunk.
        inputLabel: { shrink: true },
        htmlInput: { 'data-testid': testId },
      }}
    >
      {placeholder !== undefined ? <option value="">{placeholder}</option> : null}
      {options.map(option => (
        <option key={option.value} value={option.value}>{option.label}</option>
      ))}
    </CobraTextField>
  )
}
