/**
 * features/weather/components/site/ZoneSelector.tsx
 * ---------------------------------------------------------------------------
 * The per-zone selector (weather-source story 08, #759; WX-004). A native, labelled `select`:
 * keyboard-operable by construction (arrow keys, type-ahead, Enter/Space on every platform),
 * 44 px tall, visible focus. Choosing a zone calls `onSelect(slug)`; the page navigates to the
 * deep link `/weather/zones/:zoneSlug` and remembers the choice for the session. With one zone
 * (or none) it renders nothing: there is nothing to choose.
 *
 * WCAG 3.2.2: changing the select NEVER navigates by itself (on some platforms an arrow key on a
 * closed select fires `change` at once, which would swap the page under a keyboard user stepping
 * through the options). The reader picks, then presses the visible "Show" button (or Enter).
 *
 * World: participant. CSS Module over skin variables; no COBRA, no MUI.
 */

import { useId, useState, type FormEvent } from 'react'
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
  const [choice, setChoice] = useState(selectedSlug)
  // The shown page changed (back button, a deep link): the choice follows it.
  const [seen, setSeen] = useState(selectedSlug)
  if (seen !== selectedSlug) {
    setSeen(selectedSlug)
    setChoice(selectedSlug)
  }
  if (zones.length <= 1) return null
  const submit = (event: FormEvent): void => {
    event.preventDefault()
    onSelect(choice)
  }
  return (
    <form className={styles.zoneBar} data-testid="weather-zone-selector" onSubmit={submit}>
      <label htmlFor={id} className={styles.zoneLabel}>Zone</label>
      <select
        id={id}
        className={styles.zoneSelect}
        value={choice}
        onChange={event => setChoice(event.target.value)}
      >
        {zones.map(zone => (
          <option key={zone.slug} value={zone.slug}>{zone.name}</option>
        ))}
      </select>
      <button type="submit" className={styles.zoneButton}>Show</button>
    </form>
  )
}
