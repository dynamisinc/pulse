/**
 * features/weather/mocks/weatherZoneStore.ts
 * ---------------------------------------------------------------------------
 * In-memory stand-in for story 02's zone API while mocks are on (weather-source story 13). It
 * follows the server's rules closely enough for the zone admin to be exercised end to end: slug
 * unique and immutable, a version that must match (409 carrying the current zone), exactly one
 * default (the first zone when none is flagged, a delete promotes the next), display order by
 * `sortOrder` then name. `weatherSiteMock` routes `/weather/zones*` here, so the participant list,
 * the staff list and the admin all read ONE state and a change shows everywhere. World: data only.
 */

import { WEATHER_ZONE_FIXTURES } from '../contract/site.fixtures'

export interface MockZoneRow {
  id: string
  slug: string
  name: string
  kind: string
  description: string | null
  sortOrder: number
  isDefault: boolean
  version: number
}

type Outcome = [number, unknown]

const idFor = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

let rows: MockZoneRow[] = []
let nextId = 1

export function resetWeatherZoneMock(): void {
  rows = WEATHER_ZONE_FIXTURES.map((zone, index) => ({
    id: idFor(index + 1), slug: zone.slug, name: zone.name, kind: zone.kind,
    description: null, sortOrder: index, isDefault: zone.isDefault, version: 1,
  }))
  nextId = rows.length + 1
}
resetWeatherZoneMock()

function ordered(): MockZoneRow[] {
  return [...rows].sort((a, b) =>
    a.sortOrder - b.sortOrder || a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.slug.localeCompare(b.slug))
}

/** Exactly one default, as the server lists it: the flagged zone, else the first. */
function withDefault(): (MockZoneRow & { isDefault: boolean })[] {
  const list = ordered()
  const flagged = list.find(row => row.isDefault) ?? list[0]
  return list.map(row => ({ ...row, isDefault: row === flagged }))
}

export function participantZones() {
  return withDefault().map(({ slug, name, kind, isDefault }) => ({ slug, name, kind, isDefault }))
}

export function staffZoneList(): Outcome {
  const zones = withDefault()
  return [200, { zones, canAuthor: zones.length > 0, authoringBlockedReason: zones.length > 0 ? null : 'no_zones' }]
}

function problem(status: number, detail: string, item?: unknown): Outcome {
  return [status, item === undefined ? { detail } : { detail, item }]
}

const KINDS = ['county', 'city', 'region', 'custom']
const SLUG = /^[a-z0-9-]{1,80}$/

function parse(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string' || raw === '') return {}
  try {
    const value: unknown = JSON.parse(raw)
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

export function writeZone(method: string, id: string | null, rawBody: unknown, version: string | null): Outcome {
  const verb = method.toLowerCase()
  if (verb === 'delete') {
    const row = rows.find(entry => entry.id === id)
    if (!row) return problem(404, 'This weather zone does not exist.')
    if (version === null) return problem(400, 'version is required.')
    if (Number(version) !== row.version) return problem(409, 'This weather zone changed since you loaded it.', { ...row })
    const wasDefault = withDefault().find(entry => entry.id === row.id)?.isDefault === true
    rows = rows.filter(entry => entry !== row)
    const first = ordered()[0]
    if (wasDefault && first) { first.isDefault = true; first.version += 1 }
    return [204, null]
  }

  const body = parse(rawBody)
  const name = text(body.name)
  const kind = text(body.kind)
  const description = text(body.description)
  if (name === null) return problem(400, 'name is required.')
  if (kind === null || !KINDS.includes(kind)) return problem(400, 'kind must be one of county, city, region, custom.')

  if (verb === 'post') {
    const slug = text(body.slug)
    if (slug === null || !SLUG.test(slug)) return problem(400, "slug must be 1-80 characters of a-z, 0-9 and '-'.")
    if (rows.some(entry => entry.slug === slug)) return problem(409, `A weather zone with the slug '${slug}' already exists.`)
    const sortOrder = typeof body.sortOrder === 'number' ? body.sortOrder
      : rows.length === 0 ? 1 : Math.max(...rows.map(entry => entry.sortOrder)) + 1
    const created: MockZoneRow = {
      id: idFor(nextId++), slug, name, kind, description, sortOrder, isDefault: rows.length === 0, version: 1,
    }
    rows.push(created)
    if (body.isDefault === true) { rows.forEach(entry => { entry.isDefault = entry === created }) }
    return [201, { ...created }]
  }

  const row = rows.find(entry => entry.id === id)
  if (!row) return problem(404, 'This weather zone does not exist.')
  if (typeof body.version !== 'number') return problem(400, 'version is required.')
  if (body.version !== row.version) return problem(409, 'This weather zone changed since you loaded it.', { ...row })
  const slug = text(body.slug)
  if (slug !== null && slug !== row.slug) return problem(400, 'slug cannot be changed after the zone is created (products and forecasts reference it).')
  const isDefaultNow = withDefault().find(entry => entry.id === row.id)?.isDefault === true
  if (body.isDefault === false && isDefaultNow) {
    return problem(400, 'isDefault cannot be cleared: there is always exactly one default zone. Make another zone the default instead.')
  }
  row.name = name
  row.kind = kind
  row.description = description
  if (typeof body.sortOrder === 'number') row.sortOrder = body.sortOrder
  if (body.isDefault === true) rows.forEach(entry => { entry.isDefault = entry === row })
  row.version += 1
  return [200, { ...row, isDefault: withDefault().find(entry => entry.id === row.id)?.isDefault === true }]
}
