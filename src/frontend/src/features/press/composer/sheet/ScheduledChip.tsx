/**
 * features/press/composer/sheet/ScheduledChip.tsx
 * ---------------------------------------------------------------------------
 * THE SHARED SCHEDULED CHIP (press-room story 07 owns it; stories 08 and 09 import it so
 * neither depends on the other; D4-003). Amber, a clock icon plus text, and a countdown
 * against the SCENARIO clock:
 *
 *     (clock) Scheduled - releases in 19m   - 3:30 PM
 *
 * Props: `scheduledScenarioTime` (the embargo instant, a scenario-time ISO string),
 * `timeZone` (optional override of the exercise zone), `className`.
 *
 * SCENARIO TIME ONLY (COR-053): the countdown is `scheduledScenarioTime - scenarioNow()`
 * (via `useScenarioTime`, which follows the exercise clock, pause and time-jumps included),
 * never the wall clock; the clock time is rendered in the exercise zone. The countdown
 * re-renders on the scenario-time hook's refresh (every 15 s here), and it is NOT a live
 * region: a ticking announcement would be noise. Not colour alone: icon + words.
 *
 * World: participant. CSS Module, FontAwesome, no COBRA, no MUI.
 */

import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faClock } from '@fortawesome/free-solid-svg-icons'
import { useScenarioTime } from '@/core/clock'
import { useExerciseContext } from '@/core/exerciseContext'
import { createScenarioTimeFormatter } from '@/features/channels/primitives/dateline/datelineFormats'
import { formatCountdown } from './countdown'
import styles from './ScheduledChip.module.css'

export interface ScheduledChipProps {
  /** The embargo time (scenario-time ISO string). */
  readonly scheduledScenarioTime: string
  /** Overrides the exercise time zone (previews, tests). */
  readonly timeZone?: string
  readonly className?: string
}

const COUNTDOWN_REFRESH_MS = 15_000

export function ScheduledChip({ scheduledScenarioTime, timeZone, className }: ScheduledChipProps) {
  const exerciseZone = useExerciseContext().timeZone
  const zone = timeZone ?? exerciseZone
  const { now } = useScenarioTime(zone, COUNTDOWN_REFRESH_MS)
  const target = Date.parse(scheduledScenarioTime)
  const valid = Number.isFinite(target)
  const countdown = valid ? formatCountdown(target - now.getTime()) : ''
  const clock = valid
    ? createScenarioTimeFormatter(scheduledScenarioTime, zone, () => '').time()
    : ''
  return (
    <span
      className={className === undefined ? styles.chip : `${styles.chip} ${className}`}
      data-testid="scheduled-chip"
    >
      <FontAwesomeIcon icon={faClock} className={styles.icon} aria-hidden="true" />
      <span>{countdown === '' ? 'Scheduled' : `Scheduled \u2014 releases ${countdown}`}</span>
      {clock === '' ? null : <span className={styles.when}>{`\u00b7 ${clock}`}</span>}
    </span>
  )
}
