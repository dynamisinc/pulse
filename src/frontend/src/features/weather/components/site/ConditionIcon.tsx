/**
 * features/weather/components/site/ConditionIcon.tsx
 * ---------------------------------------------------------------------------
 * A weather condition as ICON + TEXT (weather-source story 08, #759; WX-001, NFR-001). The icon
 * is chosen from the closed `conditionCode` vocabulary and is decorative (`aria-hidden`); the
 * condition's own words are always a real text node beside it, so a condition is never carried
 * by the icon alone (greyscale, forced colours and screen readers all read the same).
 *
 * World: participant. FontAwesome, CSS Module over skin variables; no COBRA, no MUI.
 */

import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import type { WeatherConditionCode } from '@/features/weather/contract'
import { CONDITION_ICONS } from './conditionIcons'
import styles from './site.module.css'

export interface ConditionIconProps {
  readonly code: WeatherConditionCode
  /** The condition's words, verbatim from the forecast (e.g. "Partly Cloudy"). */
  readonly text: string
  readonly className?: string
}

export function ConditionIcon({ code, text, className }: ConditionIconProps) {
  return (
    <span
      className={[styles.condition, className].filter(Boolean).join(' ')}
      data-testid="weather-condition"
      data-condition-code={code}
    >
      <FontAwesomeIcon icon={CONDITION_ICONS[code]} className={styles.conditionIcon} aria-hidden="true" />
      <span>{text}</span>
    </span>
  )
}
