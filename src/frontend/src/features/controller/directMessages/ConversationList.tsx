/**
 * features/controller/directMessages/ConversationList.tsx
 * ---------------------------------------------------------------------------
 * The left column's rows (STAFF world). Each row is one native button, so Tab and Enter work;
 * the open one carries `aria-current`. Rows are memoised: a poll under burst only re-renders
 * the rows that changed (React Query keeps unchanged objects).
 */

import { memo } from 'react'
import { Box, Stack, Typography } from '@mui/material'
import { HeldTag, NeedsReplyTag, OriginTag, PersonaName, Times } from './parts'
import type { StaffDmConversation } from './types'

const Row = memo(function Row({ row, selected, timeZone, onSelect }: {
  row: StaffDmConversation
  selected: boolean
  timeZone: string
  onSelect: (row: StaffDmConversation) => void
}) {
  const { lastMessage } = row
  const sender = row.personas.find(p => p.personaId === lastMessage.senderPersonaId)
  return (
    <Box component="li" sx={{ borderBottom: '1px solid', borderColor: 'border.main' }}>
      <Box
        component="button"
        type="button"
        data-testid={`dm-row-${row.id}`}
        data-conversation-id={row.id}
        aria-current={selected ? 'true' : undefined}
        onClick={() => onSelect(row)}
        sx={{
          display: 'block',
          width: '100%',
          textAlign: 'left',
          font: 'inherit',
          color: 'inherit',
          cursor: 'pointer',
          border: 0,
          borderLeft: '4px solid',
          borderColor: selected ? 'buttonPrimary.main' : 'transparent',
          bgcolor: selected ? 'grid.main' : 'background.paper',
          px: 1.5,
          py: 1,
          '&:hover': { bgcolor: 'grid.light' },
        }}
      >
        <Stack component="span" sx={{ gap: 0.25, fontSize: 12.5 }}>
          {row.personas.map(persona => (
            <Stack
              component="span"
              direction="row"
              key={persona.personaId}
              sx={{ alignItems: 'center', gap: 0.75, flexWrap: 'wrap' }}
            >
              <PersonaName persona={persona} />
              {persona.participantHeld && <HeldTag />}
            </Stack>
          ))}
        </Stack>
        <Typography
          component="span"
          sx={{
            display: '-webkit-box',
            WebkitLineClamp: 2,
            WebkitBoxOrient: 'vertical',
            overflow: 'hidden',
            overflowWrap: 'anywhere',
            fontSize: 12,
            my: 0.5,
          }}
        >
          {`${sender === undefined ? '' : `@${sender.handle}: `}${lastMessage.preview}`}
        </Typography>
        <Stack component="span" direction="row" sx={{ gap: 0.75, flexWrap: 'wrap', mb: 0.25 }}>
          {row.needsReply && <NeedsReplyTag />}
          <OriginTag origin={lastMessage.origin} />
        </Stack>
        <Times
          scenarioTime={lastMessage.scenarioTime}
          wallClockTime={lastMessage.wallClockTime}
          timeZone={timeZone}
        />
      </Box>
    </Box>
  )
})

export function ConversationList({ rows, selectedId, timeZone, onSelect }: {
  rows: readonly StaffDmConversation[]
  selectedId: string | undefined
  timeZone: string
  onSelect: (row: StaffDmConversation) => void
}) {
  return (
    <Box component="ul" aria-label="Conversations" sx={{ listStyle: 'none', m: 0, p: 0 }}>
      {rows.map(row => (
        <Row
          key={row.id}
          row={row}
          selected={row.id === selectedId}
          timeZone={timeZone}
          onSelect={onSelect}
        />
      ))}
    </Box>
  )
}
