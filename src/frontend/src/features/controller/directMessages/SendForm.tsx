/**
 * features/controller/directMessages/SendForm.tsx
 * ---------------------------------------------------------------------------
 * The one controller send box, used to reply and to start a conversation (STAFF world). Text
 * only, 1,000 characters; the server sanitizes (NFR-004). One `clientMessageId` per attempt:
 * pressing Send again for the same sender, recipient and text reuses it, so a send that was
 * stored but not confirmed is replayed rather than duplicated. The text and that id live in the
 * panel's draft store, so they survive leaving the conversation. Ctrl/Cmd+Enter sends.
 *
 * Render it only for a controller (`useCanControl()`): for anyone else it is ABSENT.
 */

import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type Ref,
} from 'react'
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
import { staffDmKeys } from './dmStaffKeys'
import { sendStaffMessage } from './dmStaffService'
import { attemptKey, useDraft, type DraftStore } from './draftStore'
import { STAFF_DM_BODY_MAX, type StaffDmMessage } from './types'

function newClientMessageId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID()
  // Non-secure context (a dev server over plain HTTP on a LAN): a v4-shaped id.
  return 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'
    .replace(/x/g, () => Math.floor(Math.random() * 16).toString(16))
}

export interface SendFormProps {
  drafts: DraftStore
  /** The conversation id, or `NEW_MESSAGE_DRAFT`. */
  draftKey: string
  /** Undefined until a sender is chosen. */
  senderPersonaId: string | undefined
  senderHandle: string
  recipientPersonaId: string | undefined
  /** A reason sending is off (shown as text), e.g. the sender became participant-held. */
  blocked?: string
  inputRef?: Ref<HTMLTextAreaElement>
  /** Called only while this box is still on screen. */
  onSent?: (message: StaffDmMessage, recipientPersonaId: string) => void
  onSenderHeld: (personaId: string) => void
}

export function SendForm({
  drafts,
  draftKey,
  onSenderHeld,
  senderPersonaId,
  senderHandle,
  recipientPersonaId,
  blocked,
  inputRef,
  onSent,
}: SendFormProps) {
  const { exerciseId } = useExerciseContext()
  const client = useQueryClient()
  const { body, sending = false, error } = useDraft(drafts, draftKey)
  const [sent, setSent] = useState(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const blockedId = useId()

  const length = codePointLength(body)
  const over = length > STAFF_DM_BODY_MAX
  const ready = senderPersonaId !== undefined && recipientPersonaId !== undefined &&
    blocked === undefined && body.trim() !== '' && !over

  const send = async () => {
    const draft = drafts.get(draftKey)
    if (!ready || draft.sending === true) return
    const key = attemptKey(senderPersonaId, recipientPersonaId, body)
    const clientMessageId = draft.attempts?.[key] ?? newClientMessageId()
    drafts.patch(draftKey, {
      attempts: { ...draft.attempts, [key]: clientMessageId },
      senderPersonaId,
      recipientPersonaId,
      sending: true,
      error: undefined,
    })
    setSent(false)
    try {
      const message = await sendStaffMessage({
        senderPersonaId,
        recipientPersonaId,
        body,
        clientMessageId,
      })
      // Forget only what was sent: other unconfirmed ids stay, and so does anything changed since.
      const now = drafts.get(draftKey)
      const attempts = { ...now.attempts }
      delete attempts[key]
      if (attemptKey(now.senderPersonaId, now.recipientPersonaId, now.body) === key) {
        drafts.delete(draftKey)
        if (Object.keys(attempts).length > 0) drafts.patch(draftKey, { attempts })
      } else {
        drafts.patch(draftKey, { attempts, sending: false, error: undefined })
      }
      setSent(true)
      void client.invalidateQueries({ queryKey: staffDmKeys.all(exerciseId) })
      // The controller may have moved on: never pull them back.
      if (mounted.current) onSent?.(message, recipientPersonaId)
    } catch (failure) {
      const outcome = sendFailure(failure, senderHandle)
      const attempts = { ...drafts.get(draftKey).attempts }
      if (outcome.retireClientMessageId) delete attempts[key]
      drafts.patch(draftKey, { attempts, sending: false, error: outcome.message })
      if (outcome.senderHeld) onSenderHeld(senderPersonaId)
      if (outcome.refreshList) {
        void client.invalidateQueries({ queryKey: staffDmKeys.all(exerciseId) })
      }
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
        inputRef={inputRef}
        error={over}
        slotProps={{ htmlInput: { readOnly: sending } }}
        onChange={event => {
          drafts.patch(draftKey, {
            body: event.target.value, senderPersonaId, recipientPersonaId,
          })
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
          sx={{ alignItems: 'flex-start', gap: 0.75, mt: 0.5, color: 'notifications.errorText' }}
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
          // Not `disabled`: that drops keyboard focus to the body. `send` ignores the press.
          aria-disabled={!ready || sending}
          sx={{
            '&[aria-disabled="true"]': {
              background: 'primary.light',
              color: 'primary.dark',
              cursor: 'default',
            },
          }}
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
