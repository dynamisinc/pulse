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
 * OPTIONS ON THE WIRE (FC-7a). The server resolves options by "first non-null wins, no merging":
 * the call's, else the ones persisted at schedule time, else the kind's. So:
 *   - a DRAFT with the generic block shown always carries explicit options (both halves null when
 *     nothing is checked), so what you see is what happens;
 *   - a SCHEDULED item defaults to "Keep the options chosen when it was scheduled": the call
 *     carries NO options and the server uses the persisted ones (review M-3). Choosing "Replace
 *     them" reveals the options block and sends explicit ones, which replace the persisted set;
 *     sending explicit empty options here would silently wipe a schedule-time alert or post;
 *   - a kind with `ownsDeliveryOptions` carries none (see `kindEditors.ts` for what
 *   the server then does).
 *
 * The result (including any side effect that failed without blocking the publish) goes back to
 * the shell through `onDone`.
 */

import { useId, useMemo, useState, type ReactNode } from 'react'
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
  readonly outletHandleLoading?: boolean
  /** A re-read notice (the item changed since it was opened). */
  readonly notice?: ReactNode
  /** The publish no longer applies to the item's current status. */
  readonly blocked?: boolean
  readonly onClose: () => void
  readonly onDone: (result: ContentPublishResponse) => void
}

export function PublishDialog({
  item,
  ownsDeliveryOptions,
  suggestedSeverity,
  outletHandle,
  outletHandleLoading = false,
  notice,
  blocked = false,
  onClose,
  onDone,
}: PublishDialogProps) {
  const actions = useContentActions()
  const keepName = useId()
  const [options, setOptions] = useState(() =>
    defaultPublishOptionsState(item, suggestedSeverity ? { severity: suggestedSeverity } : null))
  const scheduled = item.status === 'scheduled'
  const [replace, setReplace] = useState(!scheduled)
  const [busy, setBusy] = useState(false)
  const [errors, setErrors] = useState<readonly string[]>([])
  const showOptions = !ownsDeliveryOptions && replace
  const optionError = useMemo(
    () => (showOptions ? optionsError(options) : null),
    [options, showOptions],
  )

  const confirm = async (): Promise<void> => {
    setBusy(true)
    setErrors([])
    try {
      const wire = scheduled && !replace ? null : toPublishOptions(options, item,
        ownsDeliveryOptions)
      const result = await actions.publish(item.id, wire)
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
      confirmDisabled={optionError !== null || blocked}
      busy={busy}
      errors={errors}
      onConfirm={() => void confirm()}
      onCancel={onClose}
    >
      {notice}
      <Box sx={{ fontSize: 14 }}>
        <strong>{item.headline}</strong> goes live for participants as soon as you confirm. The only
        way back
        is to retract it.
      </Box>
      {scheduled ? (
        <Box sx={{ fontSize: 12, color: 'text.secondary' }} data-testid="publish-scheduled-note">
          This item is scheduled. Publishing now replaces its schedule.
        </Box>
      ) : null}
      {scheduled && !ownsDeliveryOptions ? (
        <Box component="fieldset" sx={{ border: 0, m: 0, p: 0, display: 'flex', flexDirection: 'column', gap: 0.5 }}>
          <Box component="legend" sx={{ fontSize: 13, fontWeight: 700, mb: 0.5 }}>Delivery options</Box>
          <Box component="label" sx={{ display: 'flex', gap: 1, fontSize: 14 }}>
            <input
              type="radio"
              name={`${keepName}-delivery`}
              checked={!replace}
              onChange={() => setReplace(false)}
              data-testid="publish-keep-options"
            />
            Keep what was chosen when this was scheduled
          </Box>
          <Box sx={{ fontSize: 12, color: 'text.secondary', pl: 3 }} data-testid="publish-keep-warning">
            This may raise an alert or post from the outlet&apos;s account; this screen cannot show
            which. Choose &quot;Replace them&quot; to be certain of what goes out.
          </Box>
          <Box component="label" sx={{ display: 'flex', gap: 1, fontSize: 14 }}>
            <input
              type="radio"
              name={`${keepName}-delivery`}
              checked={replace}
              onChange={() => setReplace(true)}
              data-testid="publish-replace-options"
            />
            Replace them
          </Box>
        </Box>
      ) : null}
      {ownsDeliveryOptions ? (
        <Box sx={{ fontSize: 12, color: 'text.secondary' }} data-testid="publish-owns-delivery">
          This kind sets its own alert and post delivery in the editor, so there are no extra
          options here.
        </Box>
      ) : showOptions ? (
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
      ) : null}
    </ContentDialog>
  )
}
