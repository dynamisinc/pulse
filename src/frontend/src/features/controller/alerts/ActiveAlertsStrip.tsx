/**
 * features/controller/alerts/ActiveAlertsStrip.tsx
 * ---------------------------------------------------------------------------
 * What is on the participants' alert bar right now, and the way to take it down (#1101). Shown
 * across the top of the Controller Console and Channel content. STAFF world: COBRA components,
 * FontAwesome, MUI 9 `sx`-only.
 *
 *  - Takes no space while nothing is on the bar.
 *  - Each alert: severity (icon + word + colour, NFR-001), the headline as participants read it,
 *    when it was raised (scenario time), who raised it, and the item it came from.
 *  - Clear asks once, then every participant's bar updates by push. Controllers only: other staff
 *    see the list without the button (absent, not disabled, COR-015).
 *  - A weather alert follows its product: cleared by hand while the product still asks for one, it
 *    comes back within a minute (weather story 04). The dialog says so and points at the product.
 */

import { useEffect, useRef, useState } from 'react'
import { Box } from '@mui/material'
import { Link } from 'react-router-dom'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faBullhorn,
  faCircleInfo,
  faTriangleExclamation,
  faXmark,
  type IconDefinition,
} from '@fortawesome/free-solid-svg-icons'
import { formatScenarioTime } from '@/core/clock'
import { useExerciseContext } from '@/core/exerciseContext'
import { useCanControl } from '../access'
import { CONTENT_AUTHORING_ROUTE } from '../content/routeMeta'
import { ContentButton } from '../content/ContentButton'
import { ContentDialog } from '../content/ContentDialog'
import { useInjectAssignees } from '../runSheet/useInjectAssignees'
import type { StaffAlert, StaffAlertSeverity } from './staffAlertsService'
import { useStaffAlerts } from './useStaffAlerts'

const SEVERITY: Record<StaffAlertSeverity, { label: string; icon: IconDefinition; color: string }> = {
  info: { label: 'Info', icon: faCircleInfo, color: '#3d6a96' },
  advisory: { label: 'Advisory', icon: faTriangleExclamation, color: '#8a5a00' },
  emergency: { label: 'Emergency', icon: faBullhorn, color: '#b3261e' },
}

function SeverityTag({ severity }: { severity: StaffAlertSeverity }) {
  const { label, icon, color } = SEVERITY[severity]
  return (
    <Box
      component="span"
      sx={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 0.5,
        px: 0.875,
        py: '1px',
        fontSize: 12,
        fontWeight: 700,
        color: 'text.primary',
        border: `1px solid ${color}`,
        borderRadius: '999px',
        whiteSpace: 'nowrap',
      }}
    >
      <FontAwesomeIcon icon={icon} color={color} aria-hidden="true" />
      {label}
    </Box>
  )
}

/** The server's own actor when a weather product, not a person, puts its alert back up. */
const WEATHER_LIFECYCLE_ACTOR = 'weather-lifecycle'

/** How long the confirmation stays, so an empty bar takes no space again. */
export const OUTCOME_SHOWN_MS = 10_000

/** "by Dana Reyes", "by a scheduled item", ... The name wins; an unknown one gets a plain word. */
function raisedBy(alert: StaffAlert, nameOf: (id: string) => string | undefined): string {
  const name = nameOf(alert.actingHumanId)
  if (name) return `by ${name}`
  if (alert.actingHumanId === WEATHER_LIFECYCLE_ACTOR) return 'by the weather forecast'
  if (alert.origin === 'inject') return 'by a run sheet item'
  if (alert.origin === 'engine') return 'by the engine'
  return 'by a staff member'
}

export function ActiveAlertsStrip() {
  const { alerts, failed, clear } = useStaffAlerts()
  const { timeZone } = useExerciseContext()
  const { nameOf } = useInjectAssignees()
  const canControl = useCanControl()
  const root = useRef<HTMLDivElement>(null)
  const [asking, setAsking] = useState<StaffAlert | null>(null)
  const [busy, setBusy] = useState(false)
  const [errors, setErrors] = useState<readonly string[]>([])
  const [outcome, setOutcome] = useState('')

  useEffect(() => {
    if (outcome === '') return undefined
    const timer = window.setTimeout(() => setOutcome(''), OUTCOME_SHOWN_MS)
    return () => window.clearTimeout(timer)
  }, [outcome])

  const ask = (alert: StaffAlert): void => {
    setErrors([])
    setOutcome('')
    setAsking(alert)
  }

  const confirm = async (alert: StaffAlert): Promise<void> => {
    setBusy(true)
    setErrors([])
    try {
      const cleared = await clear(alert.id)
      setAsking(null)
      setOutcome(cleared
        ? 'Alert cleared. It is off every participant screen.'
        : 'That alert was already off the alert bar.')
      // The button that opened the dialog is gone with its row, so focus needs a home.
      root.current?.focus()
    } catch {
      setErrors(['The alert could not be cleared, so participants still see it. Try again.'])
    } finally {
      setBusy(false)
    }
  }

  const shown = alerts.length > 0 || failed || outcome !== ''
  return (
    <Box
      ref={root}
      component="section"
      aria-label="Active alerts"
      tabIndex={-1}
      data-testid="active-alerts"
      sx={{
        flex: 'none',
        outline: 'none',
        ...(shown
          ? {
            display: 'flex',
            flexDirection: 'column',
            gap: 0.75,
            px: 2.5,
            py: 1,
            bgcolor: 'background.paper',
            borderBottom: '1px solid',
            borderColor: 'divider',
            maxHeight: 180,
            overflowY: 'auto',
          }
          : {}),
      }}
    >
      {alerts.length > 0 ? (
        <Box sx={{ fontSize: 13, fontWeight: 800 }}>
          {`On the participants' alert bar now (${alerts.length})`}
        </Box>
      ) : null}
      <Box aria-live="polite" data-testid="active-alerts-outcome" sx={{ fontSize: 13 }}>
        {outcome}
      </Box>
      {failed ? (
        <Box data-testid="active-alerts-failed" sx={{ fontSize: 13 }}>
          The active alerts could not be read, so this may be out of date. Trying again.
        </Box>
      ) : null}
      {alerts.length > 0 ? (
        <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'flex', flexDirection: 'column', gap: 0.75 }}>
          {alerts.map(alert => (
            <Box
              component="li"
              key={alert.id}
              data-testid="active-alert"
              sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', fontSize: 13 }}
            >
              <SeverityTag severity={alert.severity} />
              <Box component="span" sx={{ fontWeight: 700, minWidth: 0, overflowWrap: 'anywhere' }}>
                {alert.message}
              </Box>
              <Box component="span" sx={{ color: 'text.secondary', fontSize: 12 }}>
                {`Raised ${formatScenarioTime(new Date(alert.scenarioTime), timeZone)} exercise time ${raisedBy(alert, nameOf)}`}
              </Box>
              {alert.contentId !== null && alert.contentHeadline !== null ? (
                <Box component="span" sx={{ fontSize: 12 }}>
                  {'From '}
                  <Link to={`${CONTENT_AUTHORING_ROUTE.path}?item=${encodeURIComponent(alert.contentId)}`}>
                    {alert.contentHeadline}
                  </Link>
                </Box>
              ) : null}
              <Box sx={{ flex: 1 }} />
              {canControl ? (
                <ContentButton
                  icon={faXmark}
                  label="Clear alert"
                  ariaLabel={`Clear alert: ${alert.message}`}
                  testId="clear-alert"
                  onClick={() => ask(alert)}
                />
              ) : null}
            </Box>
          ))}
        </Box>
      ) : null}

      {asking !== null ? (
        <ContentDialog
          testId="clear-alert-dialog"
          title="Clear this alert?"
          icon={faXmark}
          confirmLabel="Clear alert"
          busy={busy}
          errors={errors}
          onConfirm={() => void confirm(asking)}
          onCancel={() => setAsking(null)}
        >
          <Box sx={{ fontSize: 14 }}>
            <strong>{asking.message}</strong>
            {' leaves the alert bar on every participant screen at once. It stays in their alert history.'}
          </Box>
          {asking.sourceChannel === 'weather' ? (
            <Box data-testid="clear-alert-weather-note" sx={{ fontSize: 14 }}>
              This alert follows a weather product. While that product is in force and still asks for
              an alert, the alert comes back within a minute. To end it for good, retract or cancel
              the product.
            </Box>
          ) : null}
        </ContentDialog>
      ) : null}
    </Box>
  )
}
