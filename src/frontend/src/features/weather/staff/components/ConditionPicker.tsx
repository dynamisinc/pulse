/**
 * features/weather/staff/components/ConditionPicker.tsx
 * ---------------------------------------------------------------------------
 * The condition-code picker of the forecast editor (weather-source story 11; the closed icon
 * vocabulary of story 01). STAFF world. A native select (keyboard-operable everywhere) whose
 * options are the code's WORDS, with the icon the participant page will draw shown beside it, so
 * the controller sees icon + text (never an icon alone, NFR-001). The icon table is the site's own
 * (`conditionIcons.ts`, data only), so the editor and the page can never disagree about a code.
 */

import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { WEATHER_CONDITION_CODES, isWeatherConditionCode, type WeatherConditionCode } from '@/features/weather/contract'
import { CONDITION_ICONS } from '../../components/site/conditionIcons'
import { conditionLabel } from '../model/lookups'
import { NativeSelect } from './NativeSelect'
import { ProblemText } from './FieldProblem'

const CODE_OPTIONS = WEATHER_CONDITION_CODES.map(code => ({
  value: code,
  label: conditionLabel(code),
}))

export interface ConditionPickerProps {
  readonly label: string
  readonly value: WeatherConditionCode | ''
  readonly readOnly: boolean
  readonly error?: string | null
  readonly testId: string
  readonly onChange: (code: WeatherConditionCode | '') => void
  readonly onBlur?: () => void
}

export function ConditionPicker(props: ConditionPickerProps) {
  const { label, value, readOnly, error, testId, onChange, onBlur } = props
  return (
    <Box sx={{ display: 'flex', gap: 1, alignItems: 'flex-start' }}>
      <Box
        aria-hidden="true"
        data-testid={`${testId}-icon`}
        sx={{ width: 32, height: 40, display: 'grid', placeItems: 'center', flex: 'none' }}
      >
        {value !== '' ? <FontAwesomeIcon icon={CONDITION_ICONS[value]} /> : null}
      </Box>
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <NativeSelect
          label={label}
          required
          value={value}
          placeholder="Choose an icon"
          options={CODE_OPTIONS}
          disabled={readOnly}
          error={Boolean(error)}
          helperText={error ? <ProblemText message={error} /> : undefined}
          onChange={next => onChange(isWeatherConditionCode(next) ? next : '')}
          onBlur={onBlur}
          testId={testId}
        />
      </Box>
    </Box>
  )
}
