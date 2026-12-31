/**
 * A brand color: typed as hex, or picked from the browser's color picker beside it. STAFF world.
 */

import type { ComponentProps } from 'react'
import { Box, InputAdornment } from '@mui/material'
import { CobraTextField } from '@/theme/styledComponents'
import { HEX_COLOR_PATTERN } from '../services/exerciseSettingsService'

type ColorFieldProps = Omit<ComponentProps<typeof CobraTextField>, 'value' | 'onChange' | 'label'> & {
  readonly label: string
  readonly value: string
  readonly onValueChange: (value: string) => void
}

/** The picker only takes `#rrggbb`; a blank or unfinished color shows as gray. */
function pickerValue(value: string): string {
  const color = value.trim()
  if (!HEX_COLOR_PATTERN.test(color)) return '#808080'
  return color.length === 4 ? `#${[...color.slice(1)].map(digit => digit + digit).join('')}` : color
}

export function ColorField({ label, value, onValueChange, ...rest }: ColorFieldProps) {
  return (
    <CobraTextField
      {...rest}
      label={label}
      value={value}
      onChange={event => onValueChange(event.target.value)}
      slotProps={{
        input: {
          endAdornment: (
            <InputAdornment position="end">
              <Box
                component="input"
                type="color"
                aria-label={`Pick: ${label}`}
                value={pickerValue(value)}
                disabled={rest.disabled}
                onChange={event => onValueChange(event.target.value)}
                sx={{ width: 32, height: 28, p: 0, border: 0, bgcolor: 'transparent', cursor: 'pointer' }}
              />
            </InputAdornment>
          ),
        },
      }}
    />
  )
}
