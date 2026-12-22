/**
 * features/controller/content/RetractDialog.tsx
 * ---------------------------------------------------------------------------
 * "Retract" a PUBLISHED item (story 17, "Publish controls"): TYPE-TO-CONFIRM. STAFF world.
 * Participants lose the content at once and see only a tombstone (outlet + time retracted); a
 * controller can restore it later, but not unsee. So the confirm button stays unavailable until the
 * controller types RETRACT (any case), and the hint says so in text. That typing
 * IS the single confirmation.
 */

import { useId, useState, type ReactNode } from 'react'
import { Box } from '@mui/material'
import { faBan } from '@fortawesome/free-solid-svg-icons'
import { CobraTextField } from '@/theme/styledComponents'
import type { ChannelContentStaffDto } from '@/features/channels/contract'
import { ContentDialog } from './ContentDialog'
import { errorMessages } from './contentErrors'
import { useContentActions } from './useContentData'

export const RETRACT_WORD = 'RETRACT'

export interface RetractDialogProps {
  readonly item: ChannelContentStaffDto
  /** A re-read notice (the item changed since it was opened). */
  readonly notice?: ReactNode
  /** The retract no longer applies to the item's current status. */
  readonly blocked?: boolean
  readonly onClose: () => void
  readonly onDone: (item: ChannelContentStaffDto) => void
}

export function RetractDialog({
  item,
  notice,
  blocked = false,
  onClose,
  onDone,
}: RetractDialogProps) {
  const actions = useContentActions()
  const hintId = useId()
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [errors, setErrors] = useState<readonly string[]>([])
  const matches = typed.trim().toUpperCase() === RETRACT_WORD

  const confirm = async (): Promise<void> => {
    if (!matches) return
    setBusy(true)
    setErrors([])
    try {
      onDone(await actions.retract(item.id))
    } catch (error) {
      setErrors(errorMessages(error))
      setBusy(false)
    }
  }

  return (
    <ContentDialog
      testId="retract-dialog"
      title="Retract published item"
      icon={faBan}
      confirmLabel="Retract"
      confirmIcon={faBan}
      destructive
      confirmDisabled={!matches || blocked}
      busy={busy}
      errors={errors}
      onConfirm={() => void confirm()}
      onCancel={onClose}
    >
      {notice}
      <Box sx={{ fontSize: 14 }}>
        <strong>{item.headline}</strong> is live. Retracting removes it for participants right away;
        they will
        see only a notice that it was retracted. You can restore it afterwards.
      </Box>
      <CobraTextField
        size="small"
        label={`Type ${RETRACT_WORD} to confirm`}
        value={typed}
        onChange={event => setTyped(event.target.value)}
        autoComplete="off"
        autoFocus
        slotProps={{
          htmlInput: {
            'data-testid': 'retract-confirm-input',
            spellCheck: false,
            autoCapitalize: 'characters',
            'aria-describedby': hintId,
          },
        }}
      />
      <Box id={hintId} sx={{ fontSize: 12, color: 'text.secondary' }}>
        {matches ? 'Ready: choose Retract.' : `Retract is unavailable until you type ${RETRACT_WORD}.`}
      </Box>
    </ContentDialog>
  )
}
