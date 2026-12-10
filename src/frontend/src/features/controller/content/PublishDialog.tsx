/**
 * features/controller/content/PublishDialog.tsx
 * ---------------------------------------------------------------------------
 * "Publish now" (story 17, "Publish controls" + "Publish options"). STAFF world.
 *
 * This dialog IS the single explicit confirmation: publishing is irreversible-ish (participants
 * see it at once; the only way back is a retract), and nothing publishes on a draft save. It states
 * what happens, offers the generic delivery options (alert / paired post, both UNCHECKED) unless
 * the kind owns its delivery options, and sends one `POST .../publish`.
 *
 * OPTIONS ON THE WIRE (FC-7a). With the generic block shown, the call always carries explicit
 * options (both halves null when nothing is checked) so what you see is what happens. For a kind
 * with `ownsDeliveryOptions` the call carries NONE and the server resolves them from the payload.
 * NOTE: the staff DTO does not expose options persisted at schedule time, so publishing a
 * SCHEDULED item now starts from "nothing checked" and replaces what was chosen at schedule time;
 * the dialog says so.
 *
 * The result (including any side effect that failed without blocking the publish) goes back to
 * the shell through `onDone`.
 */

import { useMemo, useState } from 'react'
import { Box } from '@mui/material'
import { faBolt, faPaperPlane } from '@fortawesome/free-solid-svg-icons'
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
import { useContentActions } from './useContentData'
import type { ContentPublishResponse } from './types'

export interface PublishDialogProps {
  readonly item: ChannelContentStaffDto
  readonly ownsDeliveryOptions: boolean
  /** The kind's alert-severity suggestion (never raises anything by itself). */
  readonly suggestedSeverity: AlertSeverity | null
  readonly outletHandle: string | null
  readonly onClose: () => void
  readonly onDone: (result: ContentPublishResponse) => void
}

export function PublishDialog({
  item,
  ownsDeliveryOptions,
  suggestedSeverity,
  outletHandle,
  onClose,
  onDone,
}: PublishDialogProps) {
  const actions = useContentActions()
  const [options, setOptions] = useState(() =>
    defaultPublishOptionsState(item, suggestedSeverity ? { severity: suggestedSeverity } : null))
  const [busy, setBusy] = useState(false)
  const [errors, setErrors] = useState<readonly string[]>([])
  const optionError = useMemo(() => (ownsDeliveryOptions ? null : optionsError(options)), [options, ownsDeliveryOptions])

  const confirm = async (): Promise<void> => {
    setBusy(true)
    setErrors([])
    try {
      const result = await actions.publish(item.id, toPublishOptions(options, item, ownsDeliveryOptions))
      onDone(result)
    } catch (error) {
      setErrors(errorMessages(error))
      setBusy(false)
    }
  }

  return (
    <ContentDialog
      testId="publish-dialog"
      title="Publish now"
      icon={faBolt}
      confirmLabel="Publish now"
      confirmIcon={faPaperPlane}
      confirmDisabled={optionError !== null}
      busy={busy}
      errors={errors}
      onConfirm={() => void confirm()}
      onCancel={onClose}
    >
      <Box sx={{ fontSize: 14 }}>
        <strong>{item.headline}</strong> goes live for participants as soon as you confirm. The only way back
        is to retract it.
      </Box>
      {item.status === 'scheduled' ? (
        <Box sx={{ fontSize: 12, color: 'text.secondary' }} data-testid="publish-scheduled-note">
          This item is scheduled. Publishing now replaces its schedule, and the options below replace any
          chosen when it was scheduled.
        </Box>
      ) : null}
      {ownsDeliveryOptions ? (
        <Box sx={{ fontSize: 12, color: 'text.secondary' }} data-testid="publish-owns-delivery">
          This kind sets its own alert and post delivery in the editor, so there are no extra options here.
        </Box>
      ) : (
        <PublishOptionsFields
          state={options}
          onChange={setOptions}
          headline={item.headline}
          outletName={item.outlet.name}
          permalink={item.permalink}
          outletHandle={outletHandle}
          severitySuggested={suggestedSeverity !== null}
          error={optionError}
        />
      )}
    </ContentDialog>
  )
}
