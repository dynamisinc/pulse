/**
 * features/controller/portalSetup/ModuleRows.tsx
 * ---------------------------------------------------------------------------
 * The five portal modules: an on/off switch and Move up / Move down buttons each (never drag
 * only). A module whose source channel is off is disabled, with the reason as text; its stored
 * flag is kept. Changes live in the settings draft and are saved together with it. STAFF world:
 * the switch is MUI's under the COBRA theme (as `PersonaCastToggle`); COBRA has no Switch.
 */

import { useLayoutEffect, useRef, useState } from 'react'
import { Box, FormControlLabel, Switch } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faArrowDown,
  faArrowUp,
  faCircleCheck,
  faCircleMinus,
  faTriangleExclamation,
} from '@fortawesome/free-solid-svg-icons'
import {
  PORTAL_MODULE_CHANNELS,
  type PortalModuleId,
  type PortalModuleSettingDto,
} from '@/features/portal/contract'
import { isChannelOffered } from '@/core/config/offeredFeatures'
import { ContentButton } from '../content/ContentButton'
import { moved } from './settingsModel'

const MODULE_LABELS: Record<PortalModuleId, string> = {
  topStories: 'Top Stories',
  socialStream: 'Social Stream',
  pressLatest: 'Press Room',
  weather: 'Weather',
  trending: 'Trending',
}

const CHANNEL_LABELS = {
  news: 'News',
  social: 'Social',
  press: 'Press Room',
  weather: 'Weather',
} as const

/** Which channels are on: not yet known, not readable, or the enabled ids. */
export type ChannelStatus =
  | { readonly state: 'pending' }
  | { readonly state: 'error' }
  | { readonly state: 'ready'; readonly enabled: readonly string[] }

export interface ModuleRowsProps {
  readonly modules: readonly PortalModuleSettingDto[]
  readonly channels: ChannelStatus
  readonly onChange: (modules: readonly PortalModuleSettingDto[]) => void
}

export function ModuleRows({ modules, channels, onChange }: ModuleRowsProps) {
  const pending = channels.state === 'pending'
  const enabledChannels = channels.state === 'ready' ? channels.enabled : null
  const root = useRef<HTMLDivElement>(null)
  const focusAfter = useRef<{ id: PortalModuleId; direction: 'up' | 'down' } | null>(null)
  const [announce, setAnnounce] = useState('')

  // A moved row's button can lose focus or become disabled at an end: put it back.
  useLayoutEffect(() => {
    const target = focusAfter.current
    if (!target) return
    focusAfter.current = null
    const find = (direction: string) => root.current
      ?.querySelector<HTMLButtonElement>(`[data-testid="module-${direction}-${target.id}"]`)
    const wanted = find(target.direction)
    const other = find(target.direction === 'up' ? 'down' : 'up')
    const button = wanted && !wanted.disabled ? wanted : other
    button?.focus()
  }, [modules])

  const move = (index: number, delta: -1 | 1): void => {
    const module = modules[index]
    const next = moved(modules, index, delta)
    if (!module || next === modules) return
    focusAfter.current = { id: module.id, direction: delta === -1 ? 'up' : 'down' }
    setAnnounce(
      `Moved ${MODULE_LABELS[module.id]} to position ${index + delta + 1} of ${modules.length}. `
      + 'Save to apply.',
    )
    onChange(next)
  }

  return (
    <Box ref={root}>
      {pending ? (
        <Box sx={{ fontSize: 13, mb: 1 }}>Checking channel status…</Box>
      ) : null}
      {channels.state === 'error' ? (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, fontSize: 13, mb: 1 }}>
          <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden="true" />
          Channel status could not be checked. A module shown as on may be hidden from
          participants.
        </Box>
      ) : null}
      <Box
        component="ol"
        aria-label="Modules in portal order"
        sx={{ listStyle: 'none', m: 0, p: 0, display: 'flex', flexDirection: 'column', gap: 0.75 }}
      >
        {modules.map((module, index) => {
          const channel = PORTAL_MODULE_CHANNELS[module.id]
          const off = enabledChannels !== null && !enabledChannels.includes(channel)
          const label = MODULE_LABELS[module.id]
          // A channel the staff UI does not offer yet cannot be switched on, so say so instead of
          // pointing at a checkbox Exercise Settings does not show (#936).
          const reason = isChannelOffered(channel)
            ? `${CHANNEL_LABELS[channel]} channel is off`
            : 'Not available yet'
          const reasonId = `module-reason-${module.id}`
          const shown = module.enabled && !off
          const locked = off || pending
          return (
            <Box
              component="li"
              key={module.id}
              data-testid={`module-row-${module.id}`}
              sx={{
                display: 'flex',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 1.5,
                border: 1,
                borderColor: 'divider',
                borderRadius: 1,
                px: 1.5,
                py: 0.5,
                ...(off ? { bgcolor: 'action.disabledBackground' } : {}),
              }}
            >
              <Box component="strong" sx={{ minWidth: 130, fontSize: 14 }}>{label}</Box>
              <FormControlLabel
                label={module.enabled ? 'On' : 'Off'}
                control={(
                  <Switch
                    checked={module.enabled}
                    disabled={locked}
                    onChange={(_, enabled) => onChange(
                      modules.map(m => (m.id === module.id ? { ...m, enabled } : m)),
                    )}
                    slotProps={{
                      input: {
                        role: 'switch',
                        'aria-label': `Show ${label}`,
                        'aria-describedby': off ? reasonId : undefined,
                      },
                    }}
                  />
                )}
              />
              <Box
                component="span"
                sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, fontSize: 12, fontWeight: 700, flex: 1 }}
              >
                {pending ? null : (
                  <>
                    <FontAwesomeIcon
                      icon={off ? faTriangleExclamation : shown ? faCircleCheck : faCircleMinus}
                      aria-hidden="true"
                    />
                    {off ? <span id={reasonId}>{reason}</span> : shown ? 'Shown' : 'Hidden'}
                  </>
                )}
              </Box>
              <ContentButton
                label="Move up"
                ariaLabel={`Move up: ${label}`}
                icon={faArrowUp}
                disabled={locked || index === 0}
                testId={`module-up-${module.id}`}
                onClick={() => move(index, -1)}
              />
              <ContentButton
                label="Move down"
                ariaLabel={`Move down: ${label}`}
                icon={faArrowDown}
                disabled={locked || index === modules.length - 1}
                testId={`module-down-${module.id}`}
                onClick={() => move(index, 1)}
              />
            </Box>
          )
        })}
      </Box>
      <Box role="status" sx={{ fontSize: 13, mt: 0.5 }}>{announce}</Box>
    </Box>
  )
}
