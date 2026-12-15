/**
 * features/weather/components/site/ZoneSelector.tsx
 * ---------------------------------------------------------------------------
 * The per-zone selector (weather-source story 08, #759; WX-004). A native, labelled `select`:
 * keyboard-operable by construction (arrow keys, type-ahead, Enter/Space on every platform),
 * 44 px tall, visible focus. Choosing a zone calls `onSelect(slug)`; the page navigates to the
 * deep link `/weather/zones/:zoneSlug` and remembers the choice for the session. With one zone
 * (or none) it renders nothing: there is nothing to choose.
 *
 * World: participant. CSS Module over skin variables; no COBRA, no MUI.
 */

import { useId } from 'react'
import styles from './site.module.css'

export interface ZoneOption {
  readonly slug: string
  readonly name: string
}

export interface ZoneSelectorProps {
  readonly zones: readonly ZoneOption[]
  readonly selectedSlug: string
  readonly onSelect: (slug: string) => void
}

export function ZoneSelector({ zones, selectedSlug, onSelect }: ZoneSelectorProps) {
  const id = useId()
  if (zones.length <= 1) return null
  return (
    <div className={styles.zoneBar} data-testid="weather-zone-selector">
      <label htmlFor={id} className={styles.zoneLabel}>Zone</label>
      <select
        id={id}
        className={styles.zoneSelect}
        value={selectedSlug}
        onChange={event => onSelect(event.target.value)}
      >
        {zones.map(zone => (
          <option key={zone.slug} value={zone.slug}>{zone.name}</option>
        ))}
      </select>
    </div>
  )
}
