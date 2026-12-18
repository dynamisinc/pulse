/**
 * features/press/composer/sheet/AutosaveStatus.tsx
 * ---------------------------------------------------------------------------
 * The AMBIENT AUTOSAVE STATUS in the sheet's header (press-room story 07; D4-006, PRS-004).
 * There is no Save button anywhere: this passive line is the only save affordance.
 *
 *   saving    "Saving..."
 *   saved     "Saved at 2:32 PM"          (the time is SCENARIO time in the exercise zone, COR-053)
 *   error     "Not saved \u2014 retry"    (persistent; a Retry button; the text stays on the sheet)
 *   rejected  "Not saved"                 (the server refused the body; Retry + the reason)
 *   reload    "Not saved"                 (nothing more can be saved here; a "Reload page" button)
 *   conflict  "Changed elsewhere"         (the reload prompt carries the choice)
 *   idle      "Saves automatically"
 *
 * Status is text plus an icon, never colour alone (NFR-001). It is NOT itself a live region:
 * the composer's one polite region announces `saved` / `error` / `conflict` transitions, so a
 * screen reader hears each change once instead of on every keystroke.
 *
 * World: participant. CSS Module, FontAwesome, no COBRA, no MUI.
 */

import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faCircleCheck,
  faCircleNotch,
  faCloud,
  faTriangleExclamation,
} from '@fortawesome/free-solid-svg-icons'
import { autosaveText, useSavedTime } from './autosaveText'
import type { AutosaveState } from './useReleaseAutosave'
import styles from './sheet.module.css'

export interface AutosaveStatusProps {
  readonly state: AutosaveState
  /** Scenario-time ISO of the last save. */
  readonly savedAt: string | null
  readonly onRetry: () => void
  /** The `reload` state's action (defaults to reloading the page). */
  readonly onReload?: () => void
  /** Why a refused save was refused (state `rejected`). */
  readonly note?: string | null
}

export function AutosaveStatus({
  state, savedAt, onRetry, onReload = () => window.location.reload(), note = null,
}: AutosaveStatusProps) {
  const savedTime = useSavedTime(savedAt)
  const icon = state === 'saving'
    ? faCircleNotch
    : state === 'saved'
      ? faCircleCheck
      : state === 'idle'
        ? faCloud
        : faTriangleExclamation
  return (
    <span className={styles.autosave} data-testid="autosave-status" data-state={state}>
      <FontAwesomeIcon icon={icon} aria-hidden="true" />
      <span className={styles.autosaveLabel}>{autosaveText(state, savedTime)}</span>
      {state === 'error' || state === 'rejected' || state === 'reload'
        ? (
          // ONE button whose label and action follow the state: the node (and focus on it)
          // survives Retry becoming Reload page.
          <button
            type="button"
            className={styles.retry}
            onClick={state === 'reload' ? onReload : onRetry}
          >
            {state === 'reload' ? 'Reload page' : 'Retry'}
          </button>
        )
        : null}
      {note !== null && (state === 'rejected' || state === 'error' || state === 'reload')
        ? <span className={styles.autosaveNote}>{note}</span>
        : null}
    </span>
  )
}
