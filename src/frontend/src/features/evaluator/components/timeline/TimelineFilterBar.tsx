/**
 * features/evaluator/components/timeline/TimelineFilterBar.tsx
 * ---------------------------------------------------------------------------
 * The timeline's filter controls (story 06, D6-004). STAFF world (COBRA), keyboard operable.
 * CHANNEL and ORIGIN are toggle chips (several may be on); RANGE is scenario time typed in the
 * exercise zone; STORYLINE exists in mock builds only (the server has no storyline history).
 * A channel switched out of the staff UI is never offered (`core/config/offeredFeatures`).
 */

import { Box, Chip, FormControlLabel, Stack, Switch, Typography } from '@mui/material'
import { CobraTextField } from '@/theme/styledComponents'
import { isChannelOffered } from '@/core/config/offeredFeatures'
import { cobraTheme } from '@/theme/cobraTheme'
import {
  TIMELINE_QUERY_MAX_CHARS,
  type TimelineRowChannel,
  type TimelineRowOrigin,
} from '../../services/timelineService'
import type { TimelineFilterState } from './timelineFilterState'

const CHANNELS: readonly TimelineRowChannel[] = ['social', 'news', 'press', 'weather', 'system']
const ORIGINS: readonly TimelineRowOrigin[] = ['participant', 'persona', 'inject', 'engine', 'noise']
const MOCK_STORYLINES = ['All', '#WaterIssues', 'Boil Advisory', 'Millbrook Rumor']

export interface StorylineFilter {
  value: string
  onChange: (storyline: string) => void
}

function ChipGroup({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <Stack
      direction="row"
      role="group"
      aria-label={label}
      sx={{ alignItems: 'center', gap: 0.75, flexWrap: 'wrap' }}
    >
      <Typography
        aria-hidden="true"
        sx={{ fontSize: 9, fontWeight: 800, letterSpacing: '.12em', color: cobraTheme.palette.text.muted }}
      >
        {label}
      </Typography>
      {children}
    </Stack>
  )
}

function FilterChip({ label, selected, onClick }: {
  label: string
  selected: boolean
  onClick: () => void
}) {
  return (
    <Chip
      label={label}
      size="small"
      clickable
      aria-pressed={selected}
      onClick={onClick}
      sx={{
        fontWeight: 600,
        fontSize: 11,
        border: `1px solid ${selected ? '#1e3a5f' : '#c4c4c4'}`,
        bgcolor: selected ? '#1e3a5f' : 'transparent',
        color: selected ? '#fff' : '#4a4f55',
        '&:hover, &.Mui-focusVisible': { bgcolor: selected ? '#1e3a5f' : '#eef3f9' },
        '&.Mui-focusVisible': { outline: '2px solid #1e3a5f', outlineOffset: 2 },
      }}
    />
  )
}

function toggled<T>(list: readonly T[], value: T): T[] {
  return list.includes(value) ? list.filter(v => v !== value) : [...list, value]
}

export interface TimelineFilterBarProps {
  value: TimelineFilterState
  onChange: (next: TimelineFilterState) => void
  timeZone: string
  storyline?: StorylineFilter
}

export function TimelineFilterBar(props: TimelineFilterBarProps) {
  const { value, onChange, timeZone, storyline } = props
  const set = (patch: Partial<TimelineFilterState>) => onChange({ ...value, ...patch })
  const reversed = value.from !== '' && value.to !== '' && value.from > value.to

  const toggleOrigin = (origin: TimelineRowOrigin) => {
    const next = toggled(value.origin, origin)
    // Asking for NOISE rows means showing noise.
    set({
      origin: next,
      ...(origin === 'noise' && next.includes('noise') ? { includeNoise: true } : {}),
    })
  }

  return (
    <Stack
      direction="row"
      role="search"
      aria-label="Timeline filters"
      sx={{
        alignItems: 'center',
        columnGap: 2,
        rowGap: 1,
        flexWrap: 'wrap',
        bgcolor: '#fff',
        border: '1px solid #dcdcdc',
        borderRadius: '10px',
        px: 1.75,
        py: 1.25,
      }}
    >
      <ChipGroup label="CHANNEL">
        <FilterChip
          label="All"
          selected={value.channel.length === 0}
          onClick={() => set({ channel: [] })}
        />
        {CHANNELS.filter(isChannelOffered).map(channel => (
          <FilterChip
            key={channel}
            label={channel.toUpperCase()}
            selected={value.channel.includes(channel)}
            onClick={() => set({ channel: toggled(value.channel, channel) })}
          />
        ))}
      </ChipGroup>
      <ChipGroup label="ORIGIN">
        <FilterChip
          label="All"
          selected={value.origin.length === 0}
          onClick={() => set({ origin: [] })}
        />
        {ORIGINS.map(origin => (
          <FilterChip
            key={origin}
            label={origin.toUpperCase()}
            selected={value.origin.includes(origin)}
            onClick={() => toggleOrigin(origin)}
          />
        ))}
      </ChipGroup>
      {storyline && (
        <ChipGroup label="STORYLINE">
          {MOCK_STORYLINES.map(name => (
            <FilterChip
              key={name}
              label={name}
              selected={storyline.value === name}
              onClick={() => storyline.onChange(name)}
            />
          ))}
        </ChipGroup>
      )}
      <ChipGroup label="RANGE">
        <CobraTextField
          size="small"
          type="datetime-local"
          label="From (scenario)"
          value={value.from}
          onChange={e => set({ from: e.target.value })}
          slotProps={{ inputLabel: { shrink: true } }}
          sx={{ width: 200 }}
        />
        <CobraTextField
          size="small"
          type="datetime-local"
          label="To (scenario)"
          value={value.to}
          onChange={e => set({ to: e.target.value })}
          slotProps={{ inputLabel: { shrink: true } }}
          error={reversed}
          helperText={reversed ? 'To is before From' : undefined}
          sx={{ width: 200 }}
        />
        <Typography sx={{ fontSize: 10, color: cobraTheme.palette.text.muted }}>
          {timeZone}
        </Typography>
      </ChipGroup>
      <Box>
        <CobraTextField
          size="small"
          label="Search"
          placeholder="actor / handle / text…"
          value={value.search}
          onChange={e => set({ search: e.target.value })}
          slotProps={{ htmlInput: { maxLength: TIMELINE_QUERY_MAX_CHARS } }}
          sx={{ width: 210 }}
        />
      </Box>
      <FormControlLabel
        control={(
          <Switch
            size="small"
            checked={value.includeNoise}
            onChange={e => set({
              includeNoise: e.target.checked,
              ...(e.target.checked ? {} : { origin: value.origin.filter(o => o !== 'noise') }),
            })}
          />
        )}
        label="Show noise"
        slotProps={{ typography: { sx: { fontSize: 12 } } }}
      />
    </Stack>
  )
}
