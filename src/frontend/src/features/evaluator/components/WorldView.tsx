/**
 * features/evaluator/components/WorldView.tsx
 * ---------------------------------------------------------------------------
 * Read-only participant stage, pinned to "now" (D6-002, COR-013). No pause,
 * no dial, no compose, no engine control — nothing rendered disabled, just
 * absent. Steering lives in the Controller Console; this is observation
 * only. Tabs switch between Portal and Pulse; with Portal switched out (#936)
 * only Pulse is offered, so there are no tabs.
 */

import { Box, Stack, Typography, ButtonGroup, Button } from '@mui/material'
import { useEvaluatorState } from '../contexts/EvaluatorStateContext'
import { useWorldStage } from '../hooks/useWorldStage'
import { ParticipantStageFrame } from './ParticipantStageFrame'
import type { WorldChannel } from '../types'
import { isWorldChannelOffered, offeredWorldChannel } from '../offeredWorldChannels'
import { cobraTheme } from '@/theme/cobraTheme'

const CHANNELS: { value: WorldChannel; label: string }[] = [
  { value: 'portal', label: 'PORTAL' },
  { value: 'pulse', label: 'PULSE' },
]

export function WorldView() {
  const { worldChannel, setWorldChannel, nowT } = useEvaluatorState()
  const stage = useWorldStage(nowT)
  const tabs = CHANNELS.filter(c => isWorldChannelOffered(c.value))

  return (
    <Stack sx={{ gap: 1.25 }}>
      <Stack direction="row" sx={{ alignItems: 'center', flexWrap: 'wrap', gap: 1 }}>
        <Typography component="h2" sx={{ font: '800 11px ui-sans-serif,system-ui,sans-serif', letterSpacing: '.14em', color: '#4a4f55' }}>
          WORLD VIEW
        </Typography>
        <Typography sx={{ font: '500 11px ui-sans-serif,system-ui,sans-serif', color: cobraTheme.palette.text.muted }}>
          as participants see it now · read-only
        </Typography>
        <Box sx={{ flex: 1 }} />
        {tabs.length > 1 ? (
          <ButtonGroup size="small">
            {tabs.map(c => (
              <Button
                key={c.value}
                aria-pressed={worldChannel === c.value}
                onClick={() => setWorldChannel(c.value)}
                variant={worldChannel === c.value ? 'contained' : 'outlined'}
                sx={{
                  font: '700 10.5px ui-monospace,Menlo,monospace',
                  borderRadius: '999px !important',
                  px: 1.375,
                  color: 'text.primary',
                  // MUI's own hover fill is too dark for this ink on the selected button.
                  '&:hover': { bgcolor: 'primary.light' },
                }}
              >
                {c.label}
              </Button>
            ))}
          </ButtonGroup>
        ) : null}
      </Stack>

      <ParticipantStageFrame
        stage={stage}
        activeChannel={offeredWorldChannel(worldChannel)}
        showOrigins
        size="sm"
      />
    </Stack>
  )
}
