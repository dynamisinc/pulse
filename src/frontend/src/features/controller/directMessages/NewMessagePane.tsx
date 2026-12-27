/**
 * features/controller/directMessages/NewMessagePane.tsx
 * ---------------------------------------------------------------------------
 * A controller starts a conversation (STAFF world): sender persona, recipient persona, text.
 * Both choices use the console's persona picker. Senders known to be participant-held (from the
 * loaded conversations) are not offered; the server refuses the rest with a clear message.
 * The sender's voice notes are shown while writing (CTL-003).
 */

import { useState } from 'react'
import { Box, Stack, Typography } from '@mui/material'
import { PersonaContextPanel } from '@/features/controller/components/PersonaContextPanel'
import { PersonaPicker } from '@/features/controller/components/PersonaPicker'
import { ActivePersonaProvider } from '@/features/controller/hooks/useActivePersona'
import type { StaffPersona } from '@/features/personas'
import { CobraLinkButton, CobraSecondaryButton } from '@/theme/styledComponents'
import { SendForm } from './SendForm'
import type { StaffDmMessage } from './types'

type Slot = 'sender' | 'recipient'
const SLOT_WORD: Record<Slot, string> = { sender: 'From', recipient: 'To' }

export function NewMessagePane({ personas, heldPersonaIds, onSent, onClose }: {
  personas: readonly StaffPersona[]
  heldPersonaIds: ReadonlySet<string>
  onSent: (message: StaffDmMessage, recipientPersonaId: string) => void
  onClose: () => void
}) {
  const [chosen, setChosen] = useState<Partial<Record<Slot, string>>>({})
  const [picking, setPicking] = useState<Slot | undefined>('sender')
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
      {picking !== undefined && (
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
                setChosen(current => ({ ...current, [picking]: persona.id }))
                setPicking(picking === 'sender' && chosen.recipient === undefined
                  ? 'recipient'
                  : undefined)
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
