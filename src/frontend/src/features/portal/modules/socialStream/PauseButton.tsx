/**
 * features/portal/modules/socialStream/PauseButton.tsx
 * ---------------------------------------------------------------------------
 * The Pause/Resume control both Pulse modules show (WCAG 2.2.2). Participant world.
 */

import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faPause, faPlay } from '@fortawesome/free-solid-svg-icons'
import styles from './SocialStream.module.css'

export interface PauseButtonProps {
  readonly paused: boolean
  readonly onToggle: (paused: boolean) => void
}

export function PauseButton({ paused, onToggle }: PauseButtonProps) {
  return (
    <button type="button" className={styles.pause} onClick={() => onToggle(!paused)}>
      <FontAwesomeIcon icon={paused ? faPlay : faPause} aria-hidden="true" />
      {paused ? 'Resume' : 'Pause updates'}
    </button>
  )
}
