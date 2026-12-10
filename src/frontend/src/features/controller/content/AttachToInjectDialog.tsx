/**
 * features/controller/content/AttachToInjectDialog.tsx
 * ---------------------------------------------------------------------------
 * "Add to inject queue" (story 17 AC "Attach to inject"): creates a `content` inject for a draft or
 * scheduled item, with an optional planned minute and assignee. STAFF world. It is only reachable
 * when story 16 has registered its handler (`contentInjectSeam.ts`); until then the shell does not
 * offer it. Adding to the queue publishes nothing: the inject fires on its own cue.
 *
 * The assignee list is the run sheet's own (`useInjectAssignees`).
 */

import { useState } from 'react'
import { faListCheck } from '@fortawesome/free-solid-svg-icons'
import { CobraTextField } from '@/theme/styledComponents'
import type { ChannelContentStaffDto } from '@/features/channels/contract'
import { useInjectAssignees } from '../runSheet/useInjectAssignees'
import { ContentDialog } from './ContentDialog'
import { errorMessages } from './contentErrors'
import type { ContentInjectAttachHandler } from './contentInjectSeam'

export interface AttachToInjectDialogProps {
  readonly item: ChannelContentStaffDto
  readonly attach: ContentInjectAttachHandler
  readonly onClose: () => void
  readonly onDone: () => void
}

export function AttachToInjectDialog({ item, attach, onClose, onDone }: AttachToInjectDialogProps) {
  const { assignees } = useInjectAssignees()
  const [minute, setMinute] = useState('')
  const [assignee, setAssignee] = useState('')
  const [busy, setBusy] = useState(false)
  const [errors, setErrors] = useState<readonly string[]>([])
  const parsed = minute.trim() === '' ? undefined : Number(minute)
  const minuteError = parsed !== undefined && (!Number.isInteger(parsed) || parsed < 0)
    ? 'Planned minute must be a whole number, 0 or more.'
    : null

  const confirm = async (): Promise<void> => {
    if (minuteError !== null) return
    setBusy(true)
    setErrors([])
    try {
      await attach({
        contentItemId: item.id,
        ...(parsed === undefined ? {} : { plannedMinute: parsed }),
        assigneeId: assignee === '' ? null : assignee,
      })
      onDone()
    } catch (error) {
      setErrors(errorMessages(error))
      setBusy(false)
    }
  }

  return (
    <ContentDialog
      testId="attach-dialog"
      title="Add to inject queue"
      icon={faListCheck}
      confirmLabel="Add to queue"
      confirmIcon={faListCheck}
      confirmDisabled={minuteError !== null}
      busy={busy}
      errors={errors}
      onConfirm={() => void confirm()}
      onCancel={onClose}
      maxWidth="xs"
    >
      <div>
        <strong>{item.headline}</strong> joins the run sheet as a content inject. It publishes when
        the inject
        fires, not now.
      </div>
      <CobraTextField
        size="small"
        type="number"
        label="Planned minute (optional)"
        value={minute}
        onChange={event => setMinute(event.target.value)}
        error={minuteError !== null}
        helperText={minuteError ?? undefined}
        slotProps={{ htmlInput: { min: 0, 'data-testid': 'attach-minute' } }}
      />
      <CobraTextField
        select
        size="small"
        label="Assignee (optional)"
        value={assignee}
        onChange={event => setAssignee(event.target.value)}
        slotProps={{
          select: { native: true },
          htmlInput: { 'data-testid': 'attach-assignee' },
          // The empty choice has text, so the label must stay shrunk.
          inputLabel: { shrink: true },
        }}
      >
        <option value="">Unassigned</option>
        {assignees.map(person => (
          <option key={person.id} value={person.id}>{person.displayName}</option>
        ))}
      </CobraTextField>
    </ContentDialog>
  )
}
