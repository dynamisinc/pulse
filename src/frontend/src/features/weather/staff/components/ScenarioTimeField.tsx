/**
 * features/weather/staff/components/ScenarioTimeField.tsx
 * ---------------------------------------------------------------------------
 * A scenario-time input (weather-source story 11; effective, expires, observed). STAFF world.
 * The controller types a `datetime-local` value read in the EXERCISE time zone (the label names
 * the zone), and sees it as the scenario / wall PAIR the way Cadence shows dual time
 * (`ScenarioWallPair`; the wall half is an estimate and says "about"). Only the scenario instant
 * is ever stored or shown to participants (COR-053). "Now" fills the current scenario time.
 */

import { Box } from '@mui/material'
import { faClock } from '@fortawesome/free-solid-svg-icons'
import { scenarioNow } from '@/core/clock'
import { CobraTextField } from '@/theme/styledComponents'
import { ScenarioWallPair } from '@/features/controller/content/ScenarioWallPair'
import { instantToZonedLocal, zonedLocalToInstant } from '@/features/controller/content/zonedTime'
import { ContentButton } from '@/features/controller/content/ContentButton'
import { ProblemText } from './FieldProblem'

export interface ScenarioTimeFieldProps {
  readonly label: string
  /** `datetime-local` text in the exercise zone, '' when unset. */
  readonly value: string
  readonly timeZone: string
  readonly readOnly: boolean
  readonly error?: string | null
  readonly testId: string
  /** What "Now" fills. Omitted: the exercise clock. `null`: no "Now" button. */
  readonly now?: Date | null
  readonly onChange: (local: string) => void
  readonly onBlur?: () => void
}

export function ScenarioTimeField({
  label, value, timeZone, readOnly, error, testId, now, onChange, onBlur,
}: ScenarioTimeFieldProps) {
  const instant = value === '' ? null : zonedLocalToInstant(value, timeZone)
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.5, minWidth: 0 }}>
      <Box sx={{ display: 'flex', gap: 1, alignItems: 'flex-start' }}>
        <CobraTextField
          type="datetime-local"
          size="small"
          fullWidth
          required
          label={`${label} (scenario time, ${timeZone})`}
          value={value}
          error={Boolean(error)}
          helperText={error ? <ProblemText message={error} /> : undefined}
          onChange={event => onChange(event.target.value)}
          onBlur={onBlur}
          slotProps={{ inputLabel: { shrink: true }, htmlInput: { readOnly, 'data-testid': testId } }}
        />
        {!readOnly && now !== null ? (
          <ContentButton
            label="Now"
            ariaLabel={`Set ${label.toLowerCase()} to scenario now`}
            icon={faClock}
            testId={`${testId}-now`}
            onClick={() => onChange(instantToZonedLocal(now ?? scenarioNow(), timeZone))}
          />
        ) : null}
      </Box>
      {instant !== null ? <ScenarioWallPair scenarioTime={instant.toISOString()} testId={`${testId}-pair`} /> : null}
    </Box>
  )
}
