/**
 * features/controller/content/SimpleConfirmDialog.tsx
 * ---------------------------------------------------------------------------
 * The single explicit confirmation for the two remaining actions that need one: RESTORE (puts a
 * retracted item back in front of participants at once) and DELETE (a soft delete of a draft,
 * scheduled or retracted item: it leaves the list; participants never saw a draft). STAFF world.
 * Unschedule needs none (it is reversible and publishes nothing), so it has no dialog.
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
      busy={busy}
      errors={errors}
      onConfirm={() => void confirm()}
      onCancel={onClose}
      maxWidth="xs"
    >
      <Box sx={{ fontSize: 14 }}>{children}</Box>
    </ContentDialog>
  )
}
