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
 *  - The count is the shell's active set (`useActiveAlerts()`), the bar's own.
 *  - One activation emits one `portal_module_click` with the `portal_link` /
 *    `alerts` target (PC-6).
 *  - No live region or role of its own: the shell bar announces.
 *
 * Inherits its colour from the slot (the skin's on-accent on the band). Needs a
 * router, the exercise context, the session and a QueryClient.
 * World: participant. CSS Module; no COBRA, no MUI.
 */

import { faBell } from '@fortawesome/free-solid-svg-icons'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { Link } from 'react-router-dom'
import { ALERTS_PATH } from '@/features/participant-shell/components/AlertBar/alertsRoute'
import { useActiveAlerts } from '@/features/participant-shell/components/AlertBar/useActiveAlerts'
import { usePortalLinkClickTelemetry } from '../layout'
import styles from './AlertsEntry.module.css'

export function AlertsEntry() {
  const count = useActiveAlerts().length
  const trackClick = usePortalLinkClickTelemetry()

  return (
    <Link
      to={ALERTS_PATH}
      className={styles.entry}
      data-testid="portal-alerts-entry"
      onClick={() => trackClick('alerts')}
    >
      <FontAwesomeIcon icon={faBell} aria-hidden="true" />
      <span>{count > 0 ? `Alerts (${count})` : 'Alerts'}</span>
    </Link>
  )
}
