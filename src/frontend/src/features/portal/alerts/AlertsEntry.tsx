/**
 * features/portal/alerts/AlertsEntry.tsx
 * ---------------------------------------------------------------------------
 * The portal's way into the alerts history (exercise-portal story 14, #778;
 * PRT-012, D2-005): story 17 passes `<AlertsEntry />` to the masthead's
 * `alertsEntry` slot, which places it at the right of the name line.
 *
 *  - A real router link to the shell's `/alerts` (`ALERTS_PATH`), always the
 *    history, never one alert's `href` (that is the bar's "Details →").
 *  - Bell icon (decorative) + the word "Alerts" + the active count AS TEXT:
 *    "Alerts (2)". With none active it stays, without a count, so history is
 *    reachable and no empty badge is drawn.
 *  - The count is the shell's `useAlerts()` set, the one the bar renders.
 *  - No live region, role or telemetry of its own: the shell bar announces.
 *
 * Inherits its colour from the slot (the skin's on-accent on the band). Needs a
 * router, the exercise context and a QueryClient.
 * World: participant. CSS Module; no COBRA, no MUI.
 */

import { faBell } from '@fortawesome/free-solid-svg-icons'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { Link } from 'react-router-dom'
import { ALERTS_PATH } from '@/features/participant-shell/components/AlertBar/alertsRoute'
import { useAlerts } from '@/features/participant-shell/components/AlertBar/useAlerts'
import styles from './AlertsEntry.module.css'

export function AlertsEntry() {
  const count = useAlerts().length

  return (
    <Link to={ALERTS_PATH} className={styles.entry} data-testid="portal-alerts-entry">
      <FontAwesomeIcon icon={faBell} aria-hidden="true" />
      <span>{count > 0 ? `Alerts (${count})` : 'Alerts'}</span>
    </Link>
  )
}
