/**
 * features/weather/staff/timeline/timelineModel.ts
 * ---------------------------------------------------------------------------
 * The pure half of the staff timeline panel (weather story 12): zone grouping, where the "Now"
 * divider goes, and the words for a row's type, state and flags. STAFF world, no React. It only
 * READS the server's `state`, `supersededBy` and `flags`; it never derives them.
 */

import type { IconDefinition } from '@fortawesome/fontawesome-svg-core'
import {
  faBan,
  faCircleCheck,
  faCircleInfo,
  faCloud,
  faCloudSun,
  faEye,
  faHand,
  faClock,
  faHourglassEnd,
  faPowerOff,
  faTriangleExclamation,
  faForwardFast,
} from '@fortawesome/free-solid-svg-icons'
import type { WeatherZoneDto } from '../../contract'
import type { WeatherTimelineFlag, WeatherTimelineItemDto } from '../../contract/timeline'
import type { WeatherProductState } from '../../contract/vocabulary'
import { humanize } from '../model/lookups'

export interface TimelineGroup {
  /** Stable key: the zone slug, or `''` for "No zone". */
  readonly key: string
  readonly name: string
  readonly items: readonly WeatherTimelineItemDto[]
}

export const NO_ZONE_NAME = 'No zone'

/**
 * Items grouped by zone, in zone order, each group keeping the server's item order. A multi-zone
 * item appears under each of its zones. A slug that is not in `zones` (a deleted zone) still gets
 * its own group after the known ones; an item with no readable zone is under "No zone", last.
 */
export function groupByZone(
  items: readonly WeatherTimelineItemDto[],
  zones: readonly WeatherZoneDto[],
): TimelineGroup[] {
  const known = zones.map(zone => zone.slug)
  const unknown = items.flatMap(item => item.zones).filter(slug => !known.includes(slug))
  const groups: TimelineGroup[] = [...known, ...new Set(unknown)].map(slug => ({
    key: slug,
    name: zones.find(zone => zone.slug === slug)?.name ?? slug,
    items: items.filter(item => item.zones.includes(slug)),
  }))
  groups.push({ key: '', name: NO_ZONE_NAME, items: items.filter(item => item.zones.length === 0) })
  return groups.filter(group => group.items.length > 0)
}

/** The index the "Now" divider goes before: the first later or untimed item, else the end. */
export function nowIndex(items: readonly WeatherTimelineItemDto[], now: Date): number {
  const index = items.findIndex(
    item => item.scenarioTime === null || Date.parse(item.scenarioTime) > now.getTime(),
  )
  return index < 0 ? items.length : index
}

export interface Labelled {
  readonly label: string
  readonly icon: IconDefinition
}

export function typeOf(item: WeatherTimelineItemDto): Labelled {
  if (item.kind === 'forecast') return { label: 'Forecast', icon: faCloudSun }
  switch (item.productType) {
    case 'warning': return { label: 'Warning', icon: faTriangleExclamation }
    case 'watch': return { label: 'Watch', icon: faEye }
    case 'advisory': return { label: 'Advisory', icon: faCircleInfo }
    default: return { label: 'Weather product', icon: faCloud }
  }
}

const STATE_ICONS: Readonly<Record<WeatherProductState, IconDefinition>> = {
  pending: faClock,
  active: faCircleCheck,
  expired: faHourglassEnd,
  cancelled: faBan,
}

export const stateOf = (state: WeatherProductState): Labelled => ({
  label: `On site: ${humanize(state)}`,
  icon: STATE_ICONS[state],
})

export const FLAG_WORDS: Readonly<Record<WeatherTimelineFlag, Labelled>> = {
  manual: { label: 'Published by hand', icon: faHand },
  ahead_of_clock: {
    label: 'Ahead of the scenario clock: participants do not see it yet',
    icon: faForwardFast,
  },
  disabled_outlet: { label: 'Outlet is off: not shown on the Weather site', icon: faPowerOff },
}

const SUPERSEDE_WORDS = { update: 'an update', upgrade: 'an upgrade', cancel: 'a cancellation' }

/** "Superseded by an upgrade: “headline”" (the headline only when the list holds it). */
export function supersededText(
  by: NonNullable<WeatherTimelineItemDto['supersededBy']>,
  items: readonly WeatherTimelineItemDto[],
): string {
  const headline = items.find(item => item.id === by.id)?.headline
  const words = `Superseded by ${SUPERSEDE_WORDS[by.action]}`
  return headline ? `${words}: “${headline}”` : words
}
