/**
 * features/controller/directMessages/ThreadPane.tsx
 * ---------------------------------------------------------------------------
 * The open conversation (STAFF world): its two personas, every message with its origin, acting
 * human, scenario time and wall clock, and - for a controller only - the reply box. Bodies are
 * rendered as React text, never HTML (NFR-004). The reader stays at the newest message unless
 * they scrolled up (NFR-002); arrivals are announced politely as one count.
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Box, FormControlLabel, Radio, RadioGroup, Stack, Typography } from '@mui/material'
import { visuallyHidden } from '@mui/utils'
import { useCanControl } from '@/features/controller/access/useCanControl'
import { PersonaContextPanel } from '@/features/controller/components/PersonaContextPanel'
import { useInjectAssignees } from '@/features/controller/runSheet/useInjectAssignees'
import type { StaffPersona } from '@/features/personas'
import { CobraLinkButton, CobraSecondaryButton } from '@/theme/styledComponents'
import { defaultReplySide, replySides } from './dmModel'
import { useStaffThread } from './dmStaffQueries'
import { useDraft, type DraftStore } from './draftStore'
import { HeldTag, OriginTag, PersonaName, Times } from './parts'
import { SendForm } from './SendForm'
import type { StaffDmConversation, StaffDmMessage, StaffDmPersona } from './types'

const ANNOUNCE_DELAY_MS = 100

function Messages({ conversation, timeZone }: {
  conversation: StaffDmConversation
  timeZone: string
}) {
  const thread = useStaffThread(conversation.id)
  // Staff names; a participant's id is not in this roster.
  const { nameOf } = useInjectAssignees()
  const messages = useMemo(() => {
    const seen = new Map<string, StaffDmMessage>()
    for (const page of thread.data?.pages ?? []) {
      for (const message of page) seen.set(message.id, message)
    }
    return [...seen.values()].sort((a, b) => a.sequence - b.sequence)
  }, [thread.data])

  const newest = messages.at(-1)?.sequence
  // Each arrival empties the live region and fills it a moment later, so that a second
  // "1 new message" is a change and is announced again.
  const [heard, setHeard] = useState<{ sequence?: number, arrived: number }>({ arrived: 0 })
  const [words, setWords] = useState('')
  if (newest !== undefined && newest !== heard.sequence) {
    const arrived = heard.sequence === undefined
      ? 0
      : messages.filter(m => m.sequence > (heard.sequence ?? 0)).length
    setHeard({ sequence: newest, arrived })
    setWords('')
  }
  useEffect(() => {
    if (heard.arrived === 0) return undefined
    const timer = setTimeout(() => setWords(
      `${heard.arrived} new ${heard.arrived === 1 ? 'message' : 'messages'}`,
    ), ANNOUNCE_DELAY_MS)
    return () => clearTimeout(timer)
  }, [heard])

  const scroller = useRef<HTMLDivElement>(null)
  const atEnd = useRef(true)
  useLayoutEffect(() => {
    const element = scroller.current
    if (element !== null && atEnd.current) element.scrollTop = element.scrollHeight
  }, [newest])

  const byId = new Map(conversation.personas.map(p => [p.personaId, p]))

  return (
    <Box
      ref={scroller}
      data-testid="dm-thread-scroll"
      tabIndex={0}
      role="group"
      aria-label="Messages"
      onScroll={event => {
        const element = event.currentTarget
        atEnd.current = element.scrollHeight - element.scrollTop - element.clientHeight < 40
      }}
      sx={{ flex: 1, minHeight: 160, overflow: 'auto', px: 2, py: 1 }}
    >
      <Box role="status" data-testid="dm-arrivals" sx={visuallyHidden}>{words}</Box>
      {thread.failure !== null && (
        <Typography role="alert" sx={{ fontSize: 12.5, fontWeight: 600 }}>
          {thread.data === undefined
            ? 'These messages could not be loaded. Trying again.'
            : 'Could not refresh. Showing the last loaded messages.'}
        </Typography>
      )}
      {thread.isPending && thread.failure === null && (
        <Typography sx={{ fontSize: 12.5, color: 'text.muted' }}>Loading messages…</Typography>
      )}
      {thread.data !== undefined && messages.length === 0 && (
        <Typography sx={{ fontSize: 12.5, color: 'text.muted' }}>
          This conversation has no messages now.
        </Typography>
      )}
      {thread.hasNextPage && (
        <CobraLinkButton
          disabled={thread.isFetchingNextPage}
          onClick={() => {
            atEnd.current = false
            void thread.fetchNextPage()
          }}
        >
          Load older messages
        </CobraLinkButton>
      )}
      <Box component="ol" sx={{ listStyle: 'none', m: 0, p: 0 }}>
        {messages.map(message => {
          const sender = byId.get(message.senderPersonaId)
          return (
            <Box
              component="li"
              key={message.id}
              data-testid={`dm-message-${message.id}`}
              sx={{ py: 1, borderBottom: '1px solid', borderColor: 'border.main' }}
            >
              <Stack
                direction="row"
                sx={{ alignItems: 'center', gap: 0.75, flexWrap: 'wrap', fontSize: 12.5 }}
              >
                {sender === undefined
                  ? <Box component="span">Unknown persona</Box>
                  : <PersonaName persona={sender} />}
                <OriginTag origin={message.origin} />
              </Stack>
              <Typography
                sx={{ fontSize: 13, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', my: 0.5 }}
              >
                {message.body}
              </Typography>
              <Times
                scenarioTime={message.scenarioTime}
                wallClockTime={message.wallClockTime}
                timeZone={timeZone}
              />
              {message.actingHumanId !== null && (
                <Typography sx={{ fontSize: 10.5, color: 'text.muted', overflowWrap: 'anywhere' }}>
                  {nameOf(message.actingHumanId) === undefined
                    ? `Acting human ID: ${message.actingHumanId}`
                    : `Acting human: ${nameOf(message.actingHumanId)}`}
                </Typography>
              )}
            </Box>
          )
        })}
      </Box>
    </Box>
  )
}

/** The reply box. Mounted only for a controller. */
function Reply({ drafts, conversation, senderId, onSenderChange, onSenderHeld }: {
  drafts: DraftStore
  onSenderHeld: (personaId: string) => void
  conversation: StaffDmConversation
  senderId: string | undefined
  onSenderChange: (personaId: string) => void
}) {
  const { sending = false } = useDraft(drafts, conversation.id)
  const sides = replySides(conversation)
  const sender = conversation.personas.find(p => p.personaId === senderId)
  const recipient = conversation.personas.find(p => p.personaId !== senderId)

  if (sides.length === 0 && senderId === undefined) {
    return (
      <Typography sx={{ px: 2, py: 1.5, fontSize: 12.5, color: 'text.muted' }}>
        Participants hold both personas, so staff cannot reply in this conversation.
      </Typography>
    )
  }
  return (
    <Box sx={{ borderTop: '1px solid', borderColor: 'border.main', px: 2, py: 1.5 }}>
      {sides.length > 0 &&
        (sides.length > 1 || sender === undefined || sender.participantHeld) && (
        <RadioGroup
          row
          aria-label="Reply as"
          value={senderId ?? ''}
          onChange={event => onSenderChange(event.target.value)}
        >
          {sides.map(side => (
            <FormControlLabel
              key={side.personaId}
              value={side.personaId}
              control={<Radio size="small" />}
              disabled={sending}
              label={`Reply as @${side.handle}`}
            />
          ))}
        </RadioGroup>
      )}
      <SendForm
        drafts={drafts}
        draftKey={conversation.id}
        onSenderHeld={onSenderHeld}
        senderPersonaId={sender?.personaId}
        senderHandle={sender?.handle ?? ''}
        recipientPersonaId={recipient?.personaId}
        blocked={sender?.participantHeld === true
          ? `A participant now holds @${sender.handle}. Staff cannot send as that persona.`
          : undefined}
      />
    </Box>
  )
}

export function ThreadPane({
  drafts,
  conversation: row,
  heldPersonaIds,
  personas,
  timeZone,
  onSenderHeld,
  onClose,
}: {
  drafts: DraftStore
  onSenderHeld: (personaId: string) => void
  conversation: StaffDmConversation
  /** Held per any loaded row or a refused send: this row may be an older snapshot. */
  heldPersonaIds: ReadonlySet<string>
  personas: readonly StaffPersona[]
  timeZone: string
  onClose: () => void
}) {
  const canControl = useCanControl()
  const mark = (p: StaffDmPersona): StaffDmPersona =>
    heldPersonaIds.has(p.personaId) ? { ...p, participantHeld: true } : p
  const conversation: StaffDmConversation = {
    ...row,
    personas: [mark(row.personas[0]), mark(row.personas[1])],
  }
  // Chosen once: a poll must never switch who the controller is about to speak as. A kept
  // draft keeps its sender too, or a resend could go out as the other persona.
  const [senderId, setSenderId] = useState(
    () => drafts.get(conversation.id).senderPersonaId ?? defaultReplySide(conversation),
  )
  const voice = canControl ? personas.find(p => p.id === senderId) : undefined
  const heading = useRef<HTMLHeadingElement>(null)
  // Opening a conversation moves focus to it, past the rest of a long list.
  useEffect(() => {
    heading.current?.focus()
  }, [])

  return (
    <Stack sx={{ height: '100%', minHeight: 0 }}>
      <Stack
        direction="row"
        sx={{
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: 1,
          px: 2,
          py: 1,
          borderBottom: '1px solid',
          borderColor: 'border.main',
        }}
      >
        <Typography
          component="h2"
          ref={heading}
          tabIndex={-1}
          sx={{ fontSize: 14, display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' }}
        >
          <Box component="span" sx={visuallyHidden}>Conversation between </Box>
          {conversation.personas.map((persona, index) => (
            <Box
              component="span"
              key={persona.personaId}
              sx={{ display: 'inline-flex', gap: 0.75, alignItems: 'center' }}
            >
              {index > 0 && <Box component="span">and</Box>}
              <PersonaName persona={persona} />
              {persona.participantHeld && <HeldTag />}
            </Box>
          ))}
        </Typography>
        <CobraSecondaryButton size="small" onClick={onClose}>Close</CobraSecondaryButton>
      </Stack>
      {/* The sender's voice notes sit beside the thread on a wide screen, under it otherwise. */}
      <Box
        sx={{
          flex: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: { xs: 'column', lg: 'row' },
          overflow: 'auto',
        }}
      >
        <Stack sx={{ flex: 1, minWidth: 0, minHeight: { xs: 360, lg: 0 } }}>
          <Messages conversation={conversation} timeZone={timeZone} />
          {canControl && (
            <Reply
              drafts={drafts}
              conversation={conversation}
              senderId={senderId}
              onSenderChange={personaId => {
                setSenderId(personaId)
                drafts.patch(conversation.id, { senderPersonaId: personaId })
              }}
              onSenderHeld={onSenderHeld}
            />
          )}
        </Stack>
        {voice !== undefined && (
          <Box
            sx={{
              flex: 'none',
              width: { xs: 'auto', lg: 300 },
              overflow: { lg: 'auto' },
              p: 1,
              borderLeft: { lg: '1px solid' },
              borderColor: { lg: 'border.main' },
            }}
          >
            <PersonaContextPanel persona={voice} maxRecents={2} />
          </Box>
        )}
      </Box>
    </Stack>
  )
}
