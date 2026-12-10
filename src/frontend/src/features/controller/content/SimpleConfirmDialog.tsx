/**
 * features/controller/content/SimpleConfirmDialog.tsx
 * ---------------------------------------------------------------------------
 * The generic one-question confirmation: RESTORE (puts a retracted item back in front of
 * participants at once), DELETE (a soft delete of a draft, scheduled or retracted item: it leaves
 * the list; participants never saw a draft), UNSCHEDULE (says what happens to the delivery
 * options), OVERWRITE after a version conflict, and "Leave without saving?". STAFF world.
 * `notice` / `blocked` carry the "this item changed since you opened it" re-read result.
 */

import { useState } from 'react'
import { Box } from '@mui/material'
import type { IconDefinition } from '@fortawesome/fontawesome-svg-core'
import type { ReactNode } from 'react'
import { ContentDialog } from './ContentDialog'
import { errorMessages } from './contentErrors'

export interface SimpleConfirmDialogProps {
  readonly testId: string
  readonly title: string
  readonly icon: IconDefinition
  readonly confirmLabel: string
  readonly destructive?: boolean
  readonly children: ReactNode
  /** A re-read notice shown above the question (the item changed since it was opened). */
  readonly notice?: ReactNode
  /** Disables the confirm (the action no longer applies to the item's current status). */
  readonly blocked?: boolean
  /** Performs the action; a rejection is shown inline and the dialog stays open. */
  readonly onConfirm: () => Promise<void>
  readonly onClose: () => void
}

export function SimpleConfirmDialog({
  testId,
  title,
  icon,
  confirmLabel,
  destructive = false,
  children,
  notice,
  blocked = false,
  onConfirm,
  onClose,
}: SimpleConfirmDialogProps) {
  const [busy, setBusy] = useState(false)
  const [errors, setErrors] = useState<readonly string[]>([])

  const confirm = async (): Promise<void> => {
    setBusy(true)
    setErrors([])
    try {
      await onConfirm()
    } catch (error) {
      setErrors(errorMessages(error))
      setBusy(false)
    }
  }

  return (
    <ContentDialog
      testId={testId}
      title={title}
      icon={icon}
      confirmLabel={confirmLabel}
      confirmIcon={icon}
      destructive={destructive}
      confirmDisabled={blocked}
      busy={busy}
      errors={errors}
      onConfirm={() => void confirm()}
      onCancel={onClose}
      maxWidth="xs"
    >
      {notice}
      <Box sx={{ fontSize: 14 }}>{children}</Box>
    </ContentDialog>
  )
}
