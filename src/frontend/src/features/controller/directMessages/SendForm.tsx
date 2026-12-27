/**
 * features/controller/directMessages/SendForm.tsx
 * ---------------------------------------------------------------------------
 * The one controller send box, used to reply and to start a conversation (STAFF world). Text
 * only, 1,000 characters; the server sanitizes (NFR-004). One `clientMessageId` per attempt:
 * pressing Send again for the same sender, recipient and text reuses it, so a send that was
 * stored but not confirmed is replayed rather than duplicated. Ctrl/Cmd+Enter sends.
 *
 * Render it only for a controller (`useCanControl()`): for anyone else it is ABSENT.
 */

import { useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { Box, Stack, Typography } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faCircleCheck,
  faPaperPlane,
  faTriangleExclamation,
} from '@fortawesome/free-solid-svg-icons'
import { useQueryClient } from '@tanstack/react-query'
import { useExerciseContext } from '@/core/exerciseContext'
import { CobraPrimaryButton, CobraTextField } from '@/theme/styledComponents'
import { codePointLength, sendFailure } from './dmModel'
import { staffDmKeys } from './dmStaffQueries'
import { sendStaffMessage } from './dmStaffService'
import { STAFF_DM_BODY_MAX, type StaffDmMessage } from './types'

function newClientMessageId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID()
  // Non-secure context (a dev server over plain HTTP on a LAN): a v4-shaped id.
  return 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'
    .replace(/x/g, () => Math.floor(Math.random() * 16).toString(16))
}

export interface SendFormProps {
  /** Undefined until a sender is chosen. */
  senderPersonaId: string | undefined
  senderHandle: string
  recipientPersonaId: string | undefined
  /** A reason sending is off (shown as text), e.g. the sender became participant-held. */
  blocked?: string
  onSent?: (message: StaffDmMessage, recipientPersonaId: string) => void
}

export function SendForm({
  senderPersonaId,
  senderHandle,
  recipientPersonaId,
  blocked,
  onSent,
}: SendFormProps) {
  const { exerciseId } = useExerciseContext()
  const client = useQueryClient()
  const [body, setBody] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string>()
  const [sent, setSent] = useState(false)
  const attempt = useRef<{ key: string, id: string } | undefined>(undefined)
  const inFlight = useRef(false)
  const blockedId = useId()

  const length = codePointLength(body)
  const over = length > STAFF_DM_BODY_MAX
  const ready = senderPersonaId !== undefined && recipientPersonaId !== undefined &&
    blocked === undefined && body.trim() !== '' && !over

  const send = async () => {
    if (!ready || inFlight.current) return
    inFlight.current = true
    setSending(true)
    setError(undefined)
    setSent(false)
    const key = JSON.stringify([senderPersonaId, recipientPersonaId, body])
    if (attempt.current?.key !== key) attempt.current = { key, id: newClientMessageId() }
    try {
      const message = await sendStaffMessage({
        senderPersonaId,
        recipientPersonaId,
        body,
        clientMessageId: attempt.current.id,
      })
      attempt.current = undefined
      setBody('')
      setSent(true)
      void client.invalidateQueries({ queryKey: staffDmKeys.all(exerciseId) })
      onSent?.(message, recipientPersonaId)
    } catch (failure) {
      const outcome = sendFailure(failure, senderHandle)
      setError(outcome.message)
      if (outcome.retireClientMessageId) attempt.current = undefined
      if (outcome.refreshList) {
        void client.invalidateQueries({ queryKey: staffDmKeys.all(exerciseId) })
      }
    } finally {
      inFlight.current = false
      setSending(false)
    }
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    void send()
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      void send()
    }
  }

  return (
    <Box component="form" onSubmit={submit} aria-label="Send a direct message">
      <CobraTextField
        label={senderHandle === '' ? 'Message' : `Message as @${senderHandle}`}
        multiline
        minRows={2}
        maxRows={6}
        fullWidth
        size="small"
        value={body}
        error={over}
        onChange={event => {
          setBody(event.target.value)
          setSent(false)
        }}
        onKeyDown={onKeyDown}
        helperText={`${length} / ${STAFF_DM_BODY_MAX} characters${over ? ' - too long' : ''}. `
          + 'Ctrl+Enter sends.'}
      />
      {blocked !== undefined && (
        <Stack
          id={blockedId}
          role="alert"
          direction="row"
          sx={{ alignItems: 'center', gap: 0.75, mt: 0.5 }}
        >
          <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden="true" />
          <Typography sx={{ fontSize: 12.5, fontWeight: 600 }}>{blocked}</Typography>
        </Stack>
      )}
      {error !== undefined && (
        <Stack
          role="alert"
          direction="row"
          data-testid="dm-send-error"
          sx={{ alignItems: 'flex-start', gap: 0.75, mt: 0.5, color: '#b22222' }}
        >
          <FontAwesomeIcon
            icon={faTriangleExclamation}
            aria-hidden="true"
            style={{ marginTop: 3 }}
          />
          <Typography sx={{ fontSize: 12.5, fontWeight: 600 }}>{error}</Typography>
        </Stack>
      )}
      <Stack direction="row" sx={{ alignItems: 'center', gap: 1.5, mt: 0.75 }}>
        <CobraPrimaryButton
          type="submit"
          disabled={!ready || sending}
          aria-describedby={blocked !== undefined ? blockedId : undefined}
          startIcon={<FontAwesomeIcon icon={faPaperPlane} aria-hidden="true" />}
        >
          {sending ? 'Sending…' : 'Send'}
        </CobraPrimaryButton>
        <Box role="status" sx={{ fontSize: 12.5 }}>
          {sent && (
            <>
              <FontAwesomeIcon icon={faCircleCheck} aria-hidden="true" />
              {' Message sent.'}
            </>
          )}
        </Box>
      </Stack>
    </Box>
  )
}
