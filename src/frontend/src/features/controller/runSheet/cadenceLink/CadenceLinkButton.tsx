/**
 * features/controller/runSheet/cadenceLink/CadenceLinkButton.tsx
 * ---------------------------------------------------------------------------
 * "Connect Cadence" on the run sheet (#529), and its dialog. A controller makes a key here and pastes
 * it into the exercise's settings in Cadence. Cadence can then send its social media injects to this
 * run sheet and fire them. The key opens this exercise only.
 *
 * Shows nothing until the server says the feature is on.
 *
 * THE SECRET: the key is only in the dialog's own state, shown once, and gone when the dialog closes.
 * It never enters the React Query cache, storage, a toast or a log.
 *
 * STAFF world (COBRA). Times are real wall-clock times, never scenario time.
 */

import { useId, useState } from 'react'
import { Box, Dialog, DialogActions, DialogContent, DialogTitle, Typography } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCopy, faKey, faLink, faTriangleExclamation } from '@fortawesome/free-solid-svg-icons'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useExerciseContext } from '@/core/exerciseContext'
import {
  CobraDeleteButton,
  CobraLinkButton,
  CobraPrimaryButton,
  CobraSecondaryButton,
  CobraTextField,
} from '@/theme/styledComponents'
import { RunSheetButton } from '../RunSheetButtons'
import {
  createCadenceKey,
  getCadenceLink,
  revokeCadenceKey,
  type CadenceLinkStatus,
} from './cadenceLinkService'

const FAILED = 'That did not work. Check your connection and try again.'

const when = (instant: string): string => new Date(instant).toLocaleString()

function describe(status: CadenceLinkStatus): string {
  if (!status.linked) return 'Not connected.'
  const made = status.createdAt ? ` on ${when(status.createdAt)}` : ''
  const by = status.createdByName ? ` by ${status.createdByName}` : ''
  const used = status.lastUsedAt
    ? `Cadence last used it on ${when(status.lastUsedAt)}.`
    : 'Cadence has not used it yet.'
  return `A key was made${made}${by}. ${used}`
}

export function CadenceLinkButton() {
  const { exerciseId } = useExerciseContext()
  const queryClient = useQueryClient()
  const queryKey = ['cadence-link', exerciseId]
  const { data: status } = useQuery({ queryKey, queryFn: getCadenceLink })
  const [open, setOpen] = useState(false)

  if (!status?.enabled) return null

  return (
    <>
      <RunSheetButton
        icon={faLink}
        label={status.linked ? 'Cadence connected' : 'Connect Cadence'}
        ariaLabel={status.linked ? 'Cadence connected. Manage the connection' : 'Connect Cadence'}
        testId="cadence-link"
        onClick={() => setOpen(true)}
      />
      {open ? (
        <CadenceLinkDialog
          status={status}
          onChanged={() => queryClient.invalidateQueries({ queryKey })}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  )
}

interface CadenceLinkDialogProps {
  readonly status: CadenceLinkStatus
  readonly onChanged: () => Promise<void>
  readonly onClose: () => void
}

function CadenceLinkDialog({ status, onChanged, onClose }: CadenceLinkDialogProps) {
  const titleId = useId()
  const [key, setKey] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [notice, setNotice] = useState('')

  const run = async (action: () => Promise<void>): Promise<void> => {
    if (busy) return
    setBusy(true)
    setFailure(null)
    setNotice('')
    try {
      await action()
      await onChanged()
    } catch {
      setFailure(FAILED)
      // Someone else may have changed it at the same moment: show what is true now.
      void onChanged()
    } finally {
      setBusy(false)
    }
  }

  const make = () => run(async () => {
    setKey(await createCadenceKey())
    setNotice('Key made. Copy it now.')
  })

  const revoke = () => run(async () => {
    await revokeCadenceKey()
    setKey(null)
    setNotice('Disconnected. The key no longer works.')
  })

  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(key ?? '')
      setNotice('Key copied.')
    } catch {
      setNotice('The key could not be copied. Select it and copy it yourself.')
    }
  }

  // Closing early would lose a key that is shown only once, after it has already replaced the old one.
  const close = (): void => { if (!busy) onClose() }

  return (
    <Dialog
      open
      onClose={close}
      maxWidth="sm"
      fullWidth
      aria-labelledby={titleId}
      data-testid="cadence-link-dialog"
      // Keys typed here must not reach the run sheet's single-key shortcuts (as in the import dialog).
      onKeyDown={event => {
        if (!event.ctrlKey && !event.metaKey && !event.altKey) event.stopPropagation()
      }}
    >
      <DialogTitle id={titleId} sx={{ fontSize: 16, fontWeight: 800 }}>Connect Cadence</DialogTitle>
      <DialogContent sx={{ display: 'grid', gap: 1.5 }}>
        <Typography sx={{ fontSize: 13 }}>
          Make a key and paste it into this exercise&apos;s settings in Cadence. Cadence can then send
          its social media injects to this run sheet and fire them. What it does is recorded under
          the name of the person who made the key.
        </Typography>
        <Typography sx={{ fontSize: 13, fontWeight: 600 }}>{describe(status)}</Typography>

        {key !== null ? (
          <Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}>
            <CobraTextField
              label="Key (shown only once)"
              value={key}
              fullWidth
              slotProps={{ htmlInput: { readOnly: true, spellCheck: false } }}
              onFocus={event => event.target.select()}
            />
            <CobraSecondaryButton
              onClick={() => void copy()}
              startIcon={<FontAwesomeIcon icon={faCopy} aria-hidden="true" />}
            >
              Copy
            </CobraSecondaryButton>
          </Box>
        ) : null}

        {status.linked && key === null ? (
          <Typography sx={{ fontSize: 13 }}>
            Making a new key stops the current one working until you paste the new one into Cadence.
          </Typography>
        ) : null}

        {failure !== null ? (
          <Box role="alert" sx={{ display: 'flex', gap: 1, fontSize: 13 }}>
            <Box component="span" sx={{ color: 'error.main' }}>
              <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden="true" />
            </Box>
            <span>{failure}</span>
          </Box>
        ) : null}
        <Box role="status" sx={{ fontSize: 13, fontWeight: 600 }}>{notice}</Box>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2, gap: 1 }}>
        {status.linked ? (
          <CobraDeleteButton onClick={() => void revoke()} aria-disabled={busy}>
            Disconnect
          </CobraDeleteButton>
        ) : null}
        {key === null ? (
          <CobraPrimaryButton
            onClick={() => void make()}
            aria-disabled={busy}
            startIcon={<FontAwesomeIcon icon={faKey} aria-hidden="true" />}
          >
            {status.linked ? 'Make a new key' : 'Make a key'}
          </CobraPrimaryButton>
        ) : null}
        <CobraLinkButton onClick={close} aria-disabled={busy}>Close</CobraLinkButton>
      </DialogActions>
    </Dialog>
  )
}
