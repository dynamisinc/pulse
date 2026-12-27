/**
 * features/controller/directMessages/NewMessagePane.tsx
 * ---------------------------------------------------------------------------
 * A controller starts a conversation (STAFF world): sender persona, recipient persona, text.
 * Both choices use the console's persona picker. Senders known to be participant-held (from the
 * loaded conversations, or refused by the server) are not offered or sent as. The choices and
 * the text are kept in the draft store until a send is confirmed.
 * The sender's voice notes are shown while writing (CTL-003).
 */

import { useEffect, useRef, useState } from 'react'
import { Box, Stack, Typography } from '@mui/material'
import { PersonaContextPanel } from '@/features/controller/components/PersonaContextPanel'
import { PersonaPicker } from '@/features/controller/components/PersonaPicker'
import { ActivePersonaProvider } from '@/features/controller/hooks/useActivePersona'
import type { StaffPersona } from '@/features/personas'
import { CobraLinkButton, CobraSecondaryButton } from '@/theme/styledComponents'
import { NEW_MESSAGE_DRAFT, useDraft, type DraftStore } from './draftStore'
import { SendForm } from './SendForm'
import type { StaffDmMessage } from './types'

type Slot = 'sender' | 'recipient'
const SLOT_WORD: Record<Slot, string> = { sender: 'From', recipient: 'To' }

export function NewMessagePane({
  drafts,
  personas,
  heldPersonaIds,
  onSent,
  onSenderHeld,
  onClose,
}: {
  drafts: DraftStore
  personas: readonly StaffPersona[]
  heldPersonaIds: ReadonlySet<string>
  onSent: (message: StaffDmMessage, recipientPersonaId: string) => void
  onSenderHeld: (personaId: string) => void
  onClose: () => void
}) {
  const draft = useDraft(drafts, NEW_MESSAGE_DRAFT)
  const chosen: Partial<Record<Slot, string>> = {
    sender: draft.senderPersonaId,
    recipient: draft.recipientPersonaId,
  }
  const [picking, setPicking] = useState<Slot | undefined>(() => {
    if (chosen.sender === undefined) return 'sender'
    return chosen.recipient === undefined ? 'recipient' : undefined
  })
  const sending = draft.sending === true
  const messageField = useRef<HTMLTextAreaElement>(null)
  // The picker unmounts on the last choice, which would drop focus to the body.
  const focusMessage = useRef(false)
  useEffect(() => {
    if (picking !== undefined || !focusMessage.current) return
    focusMessage.current = false
    messageField.current?.focus()
  }, [picking])
  const sender = personas.find(p => p.id === chosen.sender)
  const recipient = personas.find(p => p.id === chosen.recipient)

  const candidates = picking === 'sender'
    ? personas.filter(p => !heldPersonaIds.has(p.id) && p.id !== chosen.recipient)
    : personas.filter(p => p.id !== chosen.sender)

  const slotLine = (slot: Slot, persona: StaffPersona | undefined) => (
    <Stack direction="row" sx={{ alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
      <Typography sx={{ fontSize: 12.5, width: 40, fontWeight: 800 }}>
        {SLOT_WORD[slot]}
      </Typography>
      <Typography sx={{ fontSize: 12.5 }}>
        {persona === undefined ? 'Not chosen' : `${persona.displayName} @${persona.handle}`}
      </Typography>
      <CobraLinkButton
        disabled={sending}
        onClick={() => setPicking(slot)}
        aria-label={slot === 'sender' ? 'Choose sender persona' : 'Choose recipient persona'}
      >
        {persona === undefined ? 'Choose' : 'Change'}
      </CobraLinkButton>
    </Stack>
  )

  return (
    <Stack sx={{ height: '100%', minHeight: 0, overflow: 'auto', px: 2, py: 1.5, gap: 1 }}>
      <Stack direction="row" sx={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <Typography component="h2" sx={{ fontSize: 14, fontWeight: 800 }}>New message</Typography>
        <CobraSecondaryButton size="small" onClick={onClose}>Close</CobraSecondaryButton>
      </Stack>
      {slotLine('sender', sender)}
      {slotLine('recipient', recipient)}
      {picking !== undefined && !sending && (
        <Box
          component="section"
          aria-label={picking === 'sender' ? 'Sender persona' : 'Recipient persona'}
          sx={{ flex: 'none', maxHeight: 360, overflow: 'auto' }}
        >
          {/* Its own provider: choosing here never changes the console's active persona. */}
          <ActivePersonaProvider key={picking}>
            <PersonaPicker
              personas={candidates}
              onSelect={persona => {
                drafts.patch(NEW_MESSAGE_DRAFT, picking === 'sender'
                  ? { senderPersonaId: persona.id }
                  : { recipientPersonaId: persona.id })
                const next = picking === 'sender' && chosen.recipient === undefined
                  ? 'recipient'
                  : undefined
                focusMessage.current = next === undefined
                setPicking(next)
              }}
            />
          </ActivePersonaProvider>
        </Box>
      )}
      {picking === undefined && sender !== undefined && (
        <Box sx={{ flex: 'none', maxHeight: 260, overflow: 'auto' }}>
          <PersonaContextPanel persona={sender} maxRecents={2} />
        </Box>
      )}
      <Box sx={{ flex: 'none' }}>
        <SendForm
          drafts={drafts}
          draftKey={NEW_MESSAGE_DRAFT}
          inputRef={messageField}
          onSenderHeld={onSenderHeld}
          senderPersonaId={sender?.id}
          senderHandle={sender?.handle ?? ''}
          recipientPersonaId={recipient?.id}
          blocked={sender !== undefined && heldPersonaIds.has(sender.id)
            ? `A participant holds @${sender.handle}. Choose another sender.`
            : undefined}
          onSent={onSent}
        />
      </Box>
    </Stack>
  )
}
