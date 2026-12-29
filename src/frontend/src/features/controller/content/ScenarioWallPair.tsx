/**
 * features/controller/content/ScenarioWallPair.tsx
 * ---------------------------------------------------------------------------
 * A scheduling instant as a labelled scenario / wall PAIR, the way Cadence shows dual time
 * ("Scenario Dec 2, 3:30 PM · Wall about Dec 10, 9:15 AM"). STAFF world.
 *
 * The scenario half is the instant in the EXERCISE time zone (`formatScenarioTime`). The wall half
 * is `wall` when the caller knows it exactly (a published item's wall stamp), otherwise an
 * ESTIMATE from the running scenario clock (`wallEquivalent`) labelled "about", because a pause or
 * a time jump moves it. The wall clock is staff-only: nothing here reaches a participant.
 */

import { Box } from '@mui/material'
import { formatScenarioTime } from '@/core/clock'
import { useExerciseContext } from '@/core/exerciseContext'
import { formatWall, wallEquivalent } from './zonedTime'

export interface ScenarioWallPairProps {
  /** The scenario-time instant (ISO). */
  readonly scenarioTime: string
  /** The exact wall-clock stamp, when known; otherwise the wall time is estimated. */
  readonly wall?: string | null
  readonly testId?: string
}

export function ScenarioWallPair({ scenarioTime, wall, testId = 'scenario-wall-pair' }: ScenarioWallPairProps) {
  const { timeZone } = useExerciseContext()
  const instant = new Date(scenarioTime)
  if (Number.isNaN(instant.getTime())) return null
  const exact = wall ? formatWall(wall) : ''
  const wallText = exact !== '' ? exact : `about ${formatWall(wallEquivalent(instant))}`
  return (
    <Box
      component="span"
      data-testid={testId}
      sx={{ display: 'inline-flex', gap: 1, flexWrap: 'wrap', fontSize: 12, color: 'text.secondary' }}
    >
      <span>
        <strong>Scenario</strong>{' '}
        <time dateTime={scenarioTime}>{formatScenarioTime(instant, timeZone)}</time>
      </span>
      <span aria-hidden="true">·</span>
      <span>
        <strong>Wall</strong> <span data-testid={`${testId}-wall`}>{wallText}</span>
      </span>
    </Box>
  )
}
