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

import { registerSessionReset } from '@/core/auth/sessionReset'
import { WEATHER_ZONE_FIXTURES } from '../contract/site.fixtures'
import type { WeatherTimelineDto, WeatherTimelineItemDto } from '../contract/timeline'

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

const STATUS_RANK: Record<string, number> = { published: 0, scheduled: 1, draft: 2 }

const idFor = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

/** The one fixed exercise the mock session resolves to (`MOCK_EXERCISE_CONTEXT`). */
export const MOCK_SCOPE = 'ex-mock-0001'

interface ScopeState {
  rows: MockZoneRow[]
  /** Slugs of deleted zones: reserved, as on the server. */
  deleted: Set<string>
  nextId: number
  /** zone slug -> the timeline to answer, or 'fail' for a refused read. */
  timelines: Map<string, WeatherTimelineDto | 'fail'>
}

const scopes = new Map<string, ScopeState>()

function seed(): ScopeState {
  return {
    rows: WEATHER_ZONE_FIXTURES.map((zone, index) => ({
      id: idFor(index + 1), slug: zone.slug, name: zone.name, kind: zone.kind,
      description: null, sortOrder: index, isDefault: zone.isDefault, version: 1,
    })),
    deleted: new Set(),
    nextId: WEATHER_ZONE_FIXTURES.length + 1,
    timelines: new Map(),
  }
}

function state(scope: string): ScopeState {
  let found = scopes.get(scope)
  if (!found) {
    found = seed()
    scopes.set(scope, found)
  }
  return found
}

/** Forgets every exercise's zones and timelines (a session reset; also for tests). */
export function resetWeatherZoneMock(): void {
  scopes.clear()
}
registerSessionReset(resetWeatherZoneMock, import.meta.hot ?? undefined)

/** Test and dev control: what the mock timeline answers for `zoneSlug` (default: nothing). */
export function setMockZoneTimeline(
  zoneSlug: string,
  timeline: WeatherTimelineDto | 'fail',
  scope: string = MOCK_SCOPE,
): void {
  state(scope).timelines.set(zoneSlug, timeline)
}

function emptyTimeline(): WeatherTimelineDto {
  return { nowScenarioTime: null, nowWallClock: '2026-12-02T14:40:00Z', items: [], truncated: false }
}

/**
 * `GET /weather/zones/{id}/usage`: the products that still use a zone, by the same rule as the
 * delete guard (`inForceIn`):
 * `{ count, items: [{ id, headline, status, expiresScenarioTime }], truncated }`. 404 for an
 * unknown id.
 */
export function zoneUsage(zoneId: string, scope: string): Outcome {
  const row = state(scope).rows.find(entry => entry.id === zoneId)
  if (!row) return problem(404, 'This weather zone does not exist.')
  const [status, timeline] = zoneTimeline(row.slug, scope)
  if (status !== 200) return [status, null]
  const users = inForceIn(timeline as WeatherTimelineDto)
  const items = [...users]
    .sort((a, b) => (STATUS_RANK[a.status] ?? 3) - (STATUS_RANK[b.status] ?? 3))
    // The timeline carries no expiry, so the mock's is unknown (null), as the server's can be.
    .map(item => ({
      id: item.id, headline: item.headline, status: item.status, expiresScenarioTime: null,
    }))
  const { truncated } = timeline as WeatherTimelineDto
  return [200, { count: items.length, items, truncated }]
}

export function zoneTimeline(zoneSlug: string, scope: string): Outcome {
  const found = state(scope).timelines.get(zoneSlug)
  if (found === 'fail') return [500, null]
  return [200, found ?? emptyTimeline()]
}

/**
 * Products that still use a zone: draft, scheduled or published `weather_product`s, not retracted
 * and not expired (the timeline has no expiry, so a draft or scheduled one always counts). The rule
 * the server's delete guard and the client share.
 */
export function inForceIn(timeline: WeatherTimelineDto): readonly WeatherTimelineItemDto[] {
  return timeline.items.filter(item =>
    item.kind === 'weather_product' && item.status !== 'retracted' &&
    !(item.status === 'published' && item.state === 'expired'))
}

function ordered(scope: string): MockZoneRow[] {
  return [...state(scope).rows].sort((a, b) =>
    a.sortOrder - b.sortOrder
    || a.name.toLowerCase().localeCompare(b.name.toLowerCase())
    || a.slug.localeCompare(b.slug))
}

/** Exactly one default, as the server lists it: the flagged zone, else the first. */
function withDefault(scope: string): (MockZoneRow & { isDefault: boolean })[] {
  const list = ordered(scope)
  const flagged = list.find(row => row.isDefault) ?? list[0]
  return list.map(row => ({ ...row, isDefault: row === flagged }))
}

export function participantZones(scope: string = MOCK_SCOPE) {
  return withDefault(scope).map(({ slug, name, kind, isDefault }) => (
    { slug, name, kind, isDefault }
  ))
}

export function staffZoneList(scope: string = MOCK_SCOPE): Outcome {
  const zones = withDefault(scope)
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

/** The server's refusal text: published, then scheduled, then drafts; three headlines at most. */
function refusalDetail(users: readonly WeatherTimelineItemDto[]): string {
  const rank = (item: WeatherTimelineItemDto) => STATUS_RANK[item.status] ?? 3
  const sorted = [...users].sort((a, b) => rank(a) - rank(b))
  const names = sorted.slice(0, 3).map(item =>
    item.status === 'published' ? item.headline : `${item.headline} (${item.status})`)
  const more = sorted.length > 3 ? `; and ${sorted.length - 3} more` : ''
  const one = users.length === 1
  return `${users.length} ${one ? 'product still uses' : 'products still use'} this zone `
    + `(${names.join('; ')}${more}). Retract or delete ${one ? 'it' : 'them'}, move `
    + `${one ? 'it' : 'them'} to another zone, or let ${one ? 'it' : 'them'} expire before `
    + 'deleting the zone.'
}

const NOT_FOUND = 'This weather zone does not exist.'
const STALE = 'This weather zone changed since you loaded it.'

/** Makes `target` the only flagged default, bumping the version of the zone that loses the flag. */
function setDefault(rows: MockZoneRow[], effective: string | undefined, target: MockZoneRow): void {
  for (const entry of rows) {
    const had = entry.isDefault || entry.id === effective
    entry.isDefault = entry === target
    if (had && entry !== target) entry.version += 1
  }
}

export function writeZone(
  method: string,
  id: string | null,
  rawBody: unknown,
  version: string | null,
  scope: string = MOCK_SCOPE,
): Outcome {
  const verb = method.toLowerCase()
  const st = state(scope)
  const { rows } = st
  const effectiveDefault = () => withDefault(scope).find(entry => entry.isDefault)

  if (verb === 'delete') {
    const row = rows.find(entry => entry.id === id)
    if (!row) return problem(404, NOT_FOUND)
    if (version === null) return problem(400, 'version is required.')
    if (Number(version) !== row.version) return problem(409, STALE, { ...row })
    const [, found] = zoneTimeline(row.slug, scope)
    const users = inForceIn(found as WeatherTimelineDto)
    const inForce = users.length
    if (inForce > 0) {
      return [409, {
        detail: refusalDetail(users),
        item: { ...row },
        inForceCount: inForce,
      }]
    }
    const wasDefault = effectiveDefault()?.id === row.id
    rows.splice(rows.indexOf(row), 1)
    st.deleted.add(row.slug)
    const first = ordered(scope)[0]
    if (wasDefault && first) {
      first.isDefault = true
      first.version += 1
    }
    return [204, null]
  }

  const body = parse(rawBody)
  const name = text(body.name)
  const kind = text(body.kind)
  const description = text(body.description)
  if (name === null) return problem(400, 'name is required.')
  if (kind === null || !KINDS.includes(kind)) {
    return problem(400, 'kind must be one of county, city, region, custom.')
  }

  if (verb === 'post') {
    const slug = text(body.slug)
    if (slug === null || !SLUG.test(slug)) {
      return problem(400, "slug must be 1-80 characters of a-z, 0-9 and '-'.")
    }
    if (rows.some(entry => entry.slug === slug) || st.deleted.has(slug)) {
      return problem(409, `A weather zone with the slug '${slug}' already exists.`)
    }
    const sortOrder = typeof body.sortOrder === 'number'
      ? body.sortOrder
      : rows.length === 0 ? 1 : Math.max(...rows.map(entry => entry.sortOrder)) + 1
    const created: MockZoneRow = {
      id: idFor(st.nextId++), slug, name, kind, description, sortOrder,
      isDefault: rows.length === 0, version: 1,
    }
    const before = effectiveDefault()?.id
    rows.push(created)
    if (body.isDefault === true) setDefault(rows, before, created)
    return [201, { ...created }]
  }

  const row = rows.find(entry => entry.id === id)
  if (!row) return problem(404, NOT_FOUND)
  if (typeof body.version !== 'number') return problem(400, 'version is required.')
  if (body.version !== row.version) return problem(409, STALE, { ...row })
  const slug = text(body.slug)
  if (slug !== null && slug !== row.slug) {
    return problem(400, 'slug cannot be changed after the zone is created '
      + '(products and forecasts reference it).')
  }
  const before = effectiveDefault()?.id
  if (body.isDefault === false && before === row.id) {
    return problem(400, 'isDefault cannot be cleared: there is always exactly one default zone. '
      + 'Make another zone the default instead.')
  }
  row.name = name
  row.kind = kind
  row.description = description
  if (typeof body.sortOrder === 'number') row.sortOrder = body.sortOrder
  if (body.isDefault === true) setDefault(rows, before, row)
  row.version += 1
  return [200, { ...row, isDefault: effectiveDefault()?.id === row.id }]
}
