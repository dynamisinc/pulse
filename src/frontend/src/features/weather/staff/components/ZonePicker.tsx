/**
 * features/weather/staff/components/ZonePicker.tsx
 * ---------------------------------------------------------------------------
 * Zone choice for the weather editors (weather-source story 11; zones come from `useStaffZones`,
 * story 03, over story 02's `GET /api/weather/zones`). STAFF world.
 *
 *  - `ZoneChecklist` (product): 1..12 zones, a labelled checkbox group; a chosen slug that is no
 *    longer in the exercise's list is still shown (flagged "not in this exercise") so it can be
 *    unchecked, never silently dropped.
 *  - `ZoneSelect` (forecast): exactly one zone.
 *  - Both show the "add a zone first" state when the exercise has no zones (a product or forecast
 *    cannot exist without one; zone admin is story 13), a retry when the read failed, and a
 *    polite loading line. They report the live slugs through `useZoneSlugs` for validation.
 */

import { useState } from 'react'
import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCircleExclamation, faMapLocationDot, faRotateRight } from '@fortawesome/free-solid-svg-icons'
import { ContentButton } from '@/features/controller/content/ContentButton'
import { WEATHER_LIMITS, type WeatherZoneDto } from '@/features/weather/contract'
import type { UseZonesResult } from '../../hooks/useZones'
import { ZoneAdminDialog } from '../zones/ZoneAdminDialog'
import { NativeSelect } from './NativeSelect'
import { ProblemText } from './FieldProblem'

/**
 * The clone reads the participant site, which sits behind the weather channel: a bare 404 means it
 * is off. (Zones do NOT: they come from the staff route.)
 */
export const CHANNEL_OFF_HINT =
  'Turn on the weather channel to copy a forecast. The current forecast cannot be read while it is off.'

export const ADD_ZONE_FIRST =
  'There are no weather zones yet. Add a zone first: a product or forecast needs at least one.'

function ZoneState({ zones }: { readonly zones: UseZonesResult }) {
  const [managing, setManaging] = useState(false)
  if (zones.status === 'loading') {
    return <Box role="status" sx={{ fontSize: 13 }}>Loading zones</Box>
  }
  if (zones.status === 'error') {
    return (
      <Box role="alert" sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap', fontSize: 13 }}>
        <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" />
        The zones could not be loaded.
        <ContentButton label="Retry" icon={faRotateRight} onClick={() => void zones.refetch()} />
      </Box>
    )
  }
  if ((zones.zones ?? []).length === 0) {
    return (
      <Box
        data-testid="weather-add-zone-first"
        sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap', fontSize: 13 }}
      >
        <Box role="status" sx={{ display: 'flex', gap: 1, alignItems: 'center' }}>
          <FontAwesomeIcon icon={faMapLocationDot} aria-hidden="true" />
          {ADD_ZONE_FIRST}
        </Box>
        <ContentButton
          label="Manage zones"
          icon={faMapLocationDot}
          testId="weather-manage-zones"
          onClick={() => setManaging(true)}
        />
        {managing ? <ZoneAdminDialog onClose={() => setManaging(false)} /> : null}
      </Box>
    )
  }
  return null
}

export interface ZoneChecklistProps {
  readonly zones: UseZonesResult
  readonly selected: readonly string[]
  readonly readOnly: boolean
  readonly error?: string | null
  readonly onChange: (slugs: readonly string[]) => void
  readonly onBlur?: () => void
}

export function ZoneChecklist(props: ZoneChecklistProps) {
  const { zones, selected, readOnly, error, onChange, onBlur } = props
  const listed: readonly WeatherZoneDto[] = zones.zones ?? []
  const full = selected.length >= WEATHER_LIMITS.maxZones
  const stray = selected.filter(slug => !listed.some(zone => zone.slug === slug))
  const toggle = (slug: string, on: boolean) => {
    onChange(on ? [...selected, slug] : selected.filter(entry => entry !== slug))
  }
  const row = (slug: string, name: string, unknown: boolean) => (
    <Box
      key={slug}
      component="label"
      sx={{ display: 'inline-flex', gap: 0.75, alignItems: 'center', fontSize: 14, minHeight: 28 }}
    >
      <input
        type="checkbox"
        checked={selected.includes(slug)}
        disabled={readOnly || (!selected.includes(slug) && full)}
        onChange={event => toggle(slug, event.target.checked)}
        onBlur={onBlur}
        data-testid={`zone-${slug}`}
      />
      {name}
      {unknown ? <span> (zone no longer listed)</span> : null}
    </Box>
  )
  return (
    <Box
      component="fieldset"
      data-testid="weather-zones"
      sx={{ border: '1px solid', borderColor: error ? 'error.main' : 'divider', borderRadius: '4px', p: 1.25, m: 0, minWidth: 0 }}
    >
      <Box component="legend" sx={{ fontSize: 13, fontWeight: 700, px: 0.5 }}>
        Zones (required, {selected.length} of up to {WEATHER_LIMITS.maxZones} chosen)
      </Box>
      <ZoneState zones={zones} />
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, columnGap: 2 }}>
        {listed.map(zone => row(zone.slug, zone.name, false))}
        {stray.map(slug => row(slug, slug, true))}
      </Box>
      {error ? <Box sx={{ fontSize: 12, mt: 0.5 }} role="alert"><ProblemText message={error} /></Box> : null}
    </Box>
  )
}

export interface ZoneSelectProps {
  readonly zones: UseZonesResult
  readonly value: string
  readonly readOnly: boolean
  readonly error?: string | null
  readonly onChange: (slug: string) => void
  readonly onBlur?: () => void
}

export function ZoneSelect({ zones, value, readOnly, error, onChange, onBlur }: ZoneSelectProps) {
  const listed = zones.zones ?? []
  const options = listed.map(zone => ({ value: zone.slug, label: zone.name }))
  if (value !== '' && !listed.some(zone => zone.slug === value)) {
    options.push({ value, label: `${value} (zone no longer listed)` })
  }
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }} data-testid="weather-zone-select">
      <ZoneState zones={zones} />
      <NativeSelect
        label="Zone"
        value={value}
        options={options}
        placeholder="Choose a zone"
        required
        disabled={readOnly || options.length === 0}
        error={Boolean(error)}
        helperText={error ? <ProblemText message={error} /> : undefined}
        onChange={onChange}
        onBlur={onBlur}
        testId="forecast-zone"
      />
    </Box>
  )
}
