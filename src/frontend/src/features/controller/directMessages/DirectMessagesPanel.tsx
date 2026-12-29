/**
 * features/controller/directMessages/DirectMessagesPanel.tsx
 * ---------------------------------------------------------------------------
 * The staff DM page body (story 05; SOC-062/061): conversations on the left ("Needs reply"
 * first), the open one or a new message on the right. STAFF world, COBRA, desktop first.
 *
 * Controllers read and send; evaluators get the same page with NO send controls (absent, not
 * disabled - CTL-033). Who may open the page at all is the registry's `allowedRoles`.
 * Both lists poll about every 10 s (`dmStaffQueries`).
 */

import { useCallback, useMemo, useRef, useState } from 'react'
import {
  Box,
  Checkbox,
  FormControlLabel,
  MenuItem,
  Stack,
  Typography,
} from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faPenToSquare, faReply } from '@fortawesome/free-solid-svg-icons'
import { useExerciseContext } from '@/core/exerciseContext'
import { useCanControl } from '@/features/controller/access/useCanControl'
import { useStaffPersonas, type StaffPersona } from '@/features/personas'
import {
  CobraPrimaryButton,
  CobraSecondaryButton,
  CobraTextField,
} from '@/theme/styledComponents'
import { ConversationList } from './ConversationList'
import { orderConversations } from './dmModel'
import { useStaffConversations } from './dmStaffQueries'
import { useDraftStore } from './draftStore'
import { NewMessagePane } from './NewMessagePane'
import { ThreadPane } from './ThreadPane'
import type { StaffDmConversation, StaffDmMessage, StaffDmPersona } from './types'

type Pane =
  | { readonly kind: 'none' }
  | { readonly kind: 'new' }
  | { readonly kind: 'thread', readonly row: StaffDmConversation }

/** A row for a conversation just opened, until the list read brings the real one. */
function rowFor(
  message: StaffDmMessage,
  personas: readonly StaffPersona[],
  held: ReadonlySet<string>,
  recipientPersonaId: string,
): StaffDmConversation | undefined {
  const sender = personas.find(p => p.id === message.senderPersonaId)
  const recipient = personas.find(p => p.id === recipientPersonaId)
  const side = (p: StaffPersona): StaffDmPersona => ({
    personaId: p.id,
    handle: p.handle,
    displayName: p.displayName,
    verified: p.verified,
    participantHeld: held.has(p.id),
  })
  if (sender === undefined || recipient === undefined) return undefined
  return {
    id: message.conversationId,
    personas: [side(sender), side(recipient)],
    lastMessage: {
      preview: message.body,
      senderPersonaId: message.senderPersonaId,
      origin: message.origin,
      scenarioTime: message.scenarioTime,
      wallClockTime: message.wallClockTime,
    },
    needsReply: false,
  }
}

export function DirectMessagesPanel() {
  const { timeZone } = useExerciseContext()
  const canControl = useCanControl()
  const [needsReply, setNeedsReply] = useState(false)
  const [personaId, setPersonaId] = useState('')
  const [pane, setPane] = useState<Pane>({ kind: 'none' })
  const { personas } = useStaffPersonas()
  const list = useStaffConversations({ needsReply, personaId })

  const rows = useMemo(() => orderConversations(list.data?.pages ?? []), [list.data])
  const drafts = useDraftStore()
  // Senders the server refused as held: a held persona may have no loaded conversation.
  const [refused, setRefused] = useState<readonly string[]>([])
  const addRefused = useCallback(
    (id: string) => setRefused(current => current.includes(id) ? current : [...current, id]),
    [],
  )
  const held = useMemo(
    () => new Set([
      ...refused,
      ...rows.flatMap(row =>
        row.personas.filter(p => p.participantHeld).map(p => p.personaId)),
    ]),
    [rows, refused],
  )
  const listRef = useRef<HTMLDivElement>(null)
  const newButton = useRef<HTMLButtonElement>(null)
  const needsReplyBox = useRef<HTMLInputElement>(null)

  // Keep the open conversation current, and keep showing it if a filter drops it from the list.
  if (pane.kind === 'thread') {
    const live = rows.find(row => row.id === pane.row.id)
    if (live !== undefined && live !== pane.row) setPane({ kind: 'thread', row: live })
  }
  const select = useCallback(
    (row: StaffDmConversation) => setPane({ kind: 'thread', row }),
    [],
  )
  // Closing the pane would drop focus to the body: put it back where the controller came from.
  const close = () => {
    const opened = pane.kind === 'thread' ? pane.row.id : undefined
    const row = [...listRef.current?.querySelectorAll<HTMLElement>('[data-conversation-id]') ?? []]
      .find(element => element.dataset.conversationId === opened)
    const target = row ?? newButton.current ?? needsReplyBox.current
    target?.focus()
    setPane({ kind: 'none' })
  }

  const waiting = rows.filter(row => row.needsReply).length

  return (
    <Stack sx={{ height: '100%', minHeight: 0, p: 2, gap: 1.5 }}>
      <Stack
        direction="row"
        sx={{ justifyContent: 'space-between', alignItems: 'center', gap: 2, flexWrap: 'wrap' }}
      >
        <Box>
          <Typography component="h1" sx={{ fontSize: 20, fontWeight: 800 }}>
            Direct messages
          </Typography>
          <Typography sx={{ fontSize: 12, color: 'text.muted' }}>
            Participant and persona messages. Participants are told that exercise staff can
            read them.
          </Typography>
        </Box>
        {canControl && (
          <CobraPrimaryButton
            ref={newButton}
            onClick={() => setPane({ kind: 'new' })}
            startIcon={<FontAwesomeIcon icon={faPenToSquare} aria-hidden="true" />}
          >
            New message
          </CobraPrimaryButton>
        )}
      </Stack>

      <Box
        sx={{
          flex: 1,
          minHeight: 0,
          display: 'grid',
          gap: 1.5,
          gridTemplateColumns: { xs: 'minmax(0,1fr)', md: '380px minmax(0,1fr)' },
          gridTemplateRows: { md: 'minmax(0,1fr)' },
        }}
      >
        <Stack
          component="section"
          aria-label="Conversation list"
          sx={{
            minHeight: 0,
            bgcolor: 'background.paper',
            border: '1px solid',
            borderColor: 'border.main',
            borderRadius: 1,
          }}
        >
          <Stack sx={{ p: 1.5, gap: 1, borderBottom: '1px solid', borderColor: 'border.main' }}>
            <FormControlLabel
              control={(
                <Checkbox
                  size="small"
                  slotProps={{ input: { ref: needsReplyBox } }}
                  checked={needsReply}
                  onChange={event => setNeedsReply(event.target.checked)}
                />
              )}
              label={(
                <Typography component="span" sx={{ fontSize: 13 }}>
                  <FontAwesomeIcon icon={faReply} aria-hidden="true" />
                  {' Needs reply only'}
                </Typography>
              )}
            />
            <CobraTextField
              select
              size="small"
              fullWidth
              label="Persona"
              value={personaId}
              onChange={event => setPersonaId(event.target.value)}
              slotProps={{ select: { displayEmpty: true }, inputLabel: { shrink: true } }}
            >
              <MenuItem value="">All personas</MenuItem>
              {personas.map(persona => (
                <MenuItem key={persona.id} value={persona.id}>
                  {`${persona.displayName} @${persona.handle}`}
                </MenuItem>
              ))}
            </CobraTextField>
            <Typography role="status" sx={{ fontSize: 12, fontWeight: 700 }}>
              {list.data === undefined
                ? ''
                : `${waiting} ${waiting === 1 ? 'needs' : 'need'} a reply of ${rows.length} loaded`}
            </Typography>
          </Stack>
          <Box ref={listRef} sx={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
            {list.failure !== null && (
              <Typography role="alert" sx={{ p: 1.5, fontSize: 12.5, fontWeight: 600 }}>
                {list.data === undefined
                  ? 'Conversations could not be loaded. Trying again.'
                  : 'Could not refresh. Showing the last loaded list.'}
              </Typography>
            )}
            {list.isPending && list.failure === null && (
              <Typography sx={{ p: 1.5, fontSize: 12.5 }}>Loading conversations…</Typography>
            )}
            {list.data !== undefined && rows.length === 0 && (
              <Typography sx={{ p: 1.5, fontSize: 12.5, color: 'text.muted' }}>
                {needsReply || personaId !== ''
                  ? 'No conversation matches these filters.'
                  : 'No direct messages yet.'}
              </Typography>
            )}
            <ConversationList
              rows={rows}
              selectedId={pane.kind === 'thread' ? pane.row.id : undefined}
              timeZone={timeZone}
              onSelect={select}
            />
            {list.hasNextPage && (
              <Box sx={{ p: 1.5 }}>
                <CobraSecondaryButton
                  fullWidth
                  disabled={list.isFetchingNextPage}
                  onClick={() => void list.fetchNextPage()}
                >
                  Load older conversations
                </CobraSecondaryButton>
              </Box>
            )}
          </Box>
        </Stack>

        <Box
          component="section"
          aria-label="Conversation detail"
          sx={{
            minHeight: { xs: 480, md: 0 },
            bgcolor: 'background.paper',
            border: '1px solid',
            borderColor: 'border.main',
            borderRadius: 1,
          }}
        >
          {pane.kind === 'thread' && (
            <ThreadPane
              key={pane.row.id}
              drafts={drafts}
              onSenderHeld={addRefused}
              heldPersonaIds={held}
              conversation={pane.row}
              personas={personas}
              timeZone={timeZone}
              onClose={close}
            />
          )}
          {pane.kind === 'new' && canControl && (
            <NewMessagePane
              drafts={drafts}
              onSenderHeld={addRefused}
              personas={personas}
              heldPersonaIds={held}
              onClose={close}
              onSent={(message, recipientPersonaId) => {
                const row = rowFor(message, personas, held, recipientPersonaId)
                if (row !== undefined) select(row)
              }}
            />
          )}
          {pane.kind === 'none' && (
            <Typography sx={{ p: 2, fontSize: 13, color: 'text.muted' }}>
              Choose a conversation to read it.
            </Typography>
          )}
        </Box>
      </Box>
    </Stack>
  )
}
