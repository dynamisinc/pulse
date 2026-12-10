/**
 * features/controller/content/ScheduleDialog.tsx
 * ---------------------------------------------------------------------------
 * "Schedule" (story 17, "Publish controls" + "Publish options", FC-7a). STAFF world.
 *
 * The controller picks a SCENARIO time (a `datetime-local` read in the EXERCISE
 * time zone, since the
 * input carries no zone) and the dialog shows it back as a scenario / wall PAIR, so
 * nobody has to do
 * the arithmetic. A time already past in scenario time is refused here and by the server. The
 * delivery options chosen here are PERSISTED with the schedule and replayed when the scheduler
 * publishes (FC-7a); a kind that owns its delivery options sends none and keeps what is persisted.
 *
 * This dialog IS the single explicit confirmation. Scheduling publishes nothing now.
 */

import { useMemo, useState, type ReactNode } from 'react'
import { Box } from '@mui/material'
import { faCalendarCheck } from '@fortawesome/free-solid-svg-icons'
import { scenarioNow } from '@/core/clock'
import { useExerciseContext } from '@/core/exerciseContext'
import { CobraTextField } from '@/theme/styledComponents'
import type { ChannelContentStaffDto } from '@/features/channels/contract'
import { ContentDialog } from './ContentDialog'
import { errorMessages } from './contentErrors'
import { PublishOptionsFields } from './PublishOptionsFields'
import {
  defaultPublishOptionsState,
  optionsError,
  toPublishOptions,
  type AlertSeverity,
} from './publishOptions'
import { ScenarioWallPair } from './ScenarioWallPair'
import { useContentActions } from './useContentData'
import { instantToZonedLocal, zonedLocalToInstant } from './zonedTime'

export interface ScheduleDialogProps {
  readonly item: ChannelContentStaffDto
  readonly ownsDeliveryOptions: boolean
  readonly suggestedSeverity: AlertSeverity | null
  readonly outletHandle: string | null
  readonly outletHandleLoading?: boolean
  /** A re-read notice (the item changed since it was opened). */
  readonly notice?: ReactNode
  /** The schedule no longer applies to the item's current status. */
  readonly blocked?: boolean
  readonly onClose: () => void
  readonly onDone: (item: ChannelContentStaffDto) => void
}

/** The default time offered: ten minutes ahead of scenario now, on the minute. */
function defaultLocal(timeZone: string): string {
  const ahead = new Date(Math.ceil((scenarioNow().getTime() + 10 * 60_000) / 60_000) * 60_000)
  return instantToZonedLocal(ahead, timeZone)
}

export function ScheduleDialog({
  item,
  ownsDeliveryOptions,
  suggestedSeverity,
  outletHandle,
  outletHandleLoading = false,
  notice,
  blocked = false,
  onClose,
  onDone,
}: ScheduleDialogProps) {
  const { timeZone } = useExerciseContext()
  const actions = useContentActions()
  const [local, setLocal] = useState(() => defaultLocal(timeZone))
  const [options, setOptions] = useState(() =>
    defaultPublishOptionsState(item, suggestedSeverity ? { severity: suggestedSeverity } : null))
  const [busy, setBusy] = useState(false)
  const [errors, setErrors] = useState<readonly string[]>([])

  const instant = useMemo(() => zonedLocalToInstant(local, timeZone), [local, timeZone])
  const past = instant !== null && instant.getTime() < scenarioNow().getTime()
  const timeError = instant === null
    ? 'Choose a scenario date and time.'
    : past ? 'That scenario time has already passed. Choose a time in the future.' : null
  const optionError = ownsDeliveryOptions ? null : optionsError(options)

  const confirm = async (): Promise<void> => {
    if (instant === null || timeError !== null) return
    setBusy(true)
    setErrors([])
    try {
      const wire = toPublishOptions(options, item, ownsDeliveryOptions)
      const scheduled = await actions.schedule(item.id, {
        scenarioTime: instant.toISOString(),
        ...(wire ? { options: wire } : {}),
      })
      onDone(scheduled)
    } catch (error) {
      setErrors(errorMessages(error))
      setBusy(false)
    }
  }

  return (
    <ContentDialog
      testId="schedule-dialog"
      title="Schedule"
      icon={faCalendarCheck}
      confirmLabel="Schedule"
      confirmIcon={faCalendarCheck}
      confirmDisabled={timeError !== null || optionError !== null || blocked}
      busy={busy}
      errors={errors}
      onConfirm={() => void confirm()}
      onCancel={onClose}
    >
      {notice}
      <Box sx={{ fontSize: 14 }}>
        <strong>{item.headline}</strong> will publish by itself at the scenario time you choose.
        Nothing goes out
        now.
      </Box>
      <CobraTextField
        type="datetime-local"
        size="small"
        label={`Publish at (scenario time, ${timeZone})`}
        value={local}
        onChange={event => setLocal(event.target.value)}
        error={timeError !== null}
        helperText={timeError ?? undefined}
        slotProps={{ inputLabel: { shrink: true }, htmlInput: { 'data-testid': 'schedule-time' } }}
      />
      {instant !== null && !past ? (
        <Box data-testid="schedule-pair">
          <ScenarioWallPair scenarioTime={instant.toISOString()} testId="schedule-pair-values" />
        </Box>
      ) : null}
      {ownsDeliveryOptions ? (
        <Box sx={{ fontSize: 12, color: 'text.secondary' }} data-testid="schedule-owns-delivery">
          This kind sets its own alert and post delivery in the editor, so there are no extra
          options here.
        </Box>
      ) : (
        <PublishOptionsFields
          state={options}
          onChange={setOptions}
          headline={item.headline}
          outletName={item.outlet.name}
          permalink={item.permalink}
          outletHandle={outletHandle}
          outletHandleLoading={outletHandleLoading}
          severitySuggested={suggestedSeverity !== null}
          error={optionError}
        />
      )}
    </ContentDialog>
  )
}
