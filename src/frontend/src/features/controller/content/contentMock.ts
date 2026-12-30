/**
 * features/controller/content/contentMock.ts
 * ---------------------------------------------------------------------------
 * The in-memory stand-in for the staff content API (story 07), so the authoring surface runs under
 * `npm run dev` and in tests until a build points at the live routes. STAFF world, no UI.
 *
 * It is a faithful small server: the FC-1 state machine (`draft -> scheduled -> published ->
 * retracted -> published`, `published` stays `published` across a revise), the `version`
 * concurrency token (a stale PUT is a 409 with the item as it is now), the schedule-not-in-the-past
 * rule, "engine drafts land as drafts", revise needing a note for update / correction, and refusal
 * messages shaped like the real ones. Sanitization is NOT simulated (the real server sanitizes
 * `bodyHtml`; the preview renders through `SanitizedBody` regardless).
 *
 * Mutations answer asynchronously (a resolved promise), like a request. `resetContentMock()` and
 * `contentMockControls` are for tests and dev; the barrel does not re-export them.
 *
 * Fixtures start from the contract's staff fixtures (`MOCK_STAFF_CONTENT`) plus a draft, a
 * scheduled item and an engine draft, so every status and the "Engine draft" flag are demoable.
 */

import { scenarioNow } from '@/core/clock'
import { contentPermalink, isContentChannelId, type ChannelContentDto } from '@/features/channels/contract'
import type {
  ChannelContentStaffDto,
  ContentWriteRequest,
  PublishOptions,
} from '@/features/channels/contract'
import { MOCK_OUTLETS, MOCK_STAFF_CONTENT } from '@/features/channels/mocks'
import { SEEDED_PERSONAS } from '@/features/personas'
import { WIRE_ROOM_SLUG } from '@/features/press/contract'
import { MOCK_ME } from '../runSheet/injectMock'
import { KIND_CHANNEL } from './contentVocabulary'
import {
  ContentApiError,
  type ContentPreviewDto,
  type ContentReviseBody,
  type ContentScheduleBody,
  type ContentService,
  type StaffOutletDto,
} from './types'

const STALE_MESSAGE = 'Changed by someone else. Refresh to see the latest version.'
const NOT_FOUND_MESSAGE = 'Content item not found.'
const SCHEDULE_PAST_MESSAGE = 'scenarioTime must not be in the past (scenario time).'

/** The mock server's own mutable view of a staff item (the wire DTO is readonly). */
type MutableItem = { -readonly [K in keyof ChannelContentStaffDto]: ChannelContentStaffDto[K] }

const clone = <T>(value: T): T => structuredClone(value)

const OUTLETS: StaffOutletDto[] = MOCK_OUTLETS.map((outlet, index) => ({
  ...outlet,
  // The news outlet has a paired account so the "Post from @handle" option has something to name.
  pairedPersonaId: outlet.channelId === 'news' ? 'persona-newsline7' : null,
  logoMediaId: null,
  enabled: true,
  sortOrder: index,
  version: 1,
}))

// Org newsrooms (press-room story 13): the live server gives every org persona a newsroom outlet,
// a child of The Wire Room paired with the persona. The mock gives the first few the same, so the
// release editor's "issued as" choice has an outlet to file under.
const WIRE_ROOM = OUTLETS.find(outlet => outlet.channelId === 'press' && outlet.parentOutletId === null)
if (WIRE_ROOM) {
  SEEDED_PERSONAS.filter(persona => persona.kind === 'org').slice(0, 4).forEach((persona, index) => {
    OUTLETS.push({
      ...WIRE_ROOM,
      id: `mock-newsroom-${persona.id}`,
      slug: `newsroom-${persona.handle.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      name: `${persona.displayName} Newsroom`,
      parentOutletId: WIRE_ROOM.id,
      pairedPersonaId: persona.id,
      sortOrder: 10 + index,
    })
  })
}

/** The outlets the mock starts with; `mockCreateOutlet` rows beyond it are dropped on reset. */
const SEEDED_OUTLET_COUNT = OUTLETS.length

function refOf(outlet: StaffOutletDto): MutableItem['outlet'] {
  return {
    id: outlet.id,
    channelId: outlet.channelId,
    slug: outlet.slug,
    name: outlet.name,
    skinKey: outlet.skinKey,
  }
}

function slugOf(headline: string): string {
  const slug = headline.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80)
  return slug === '' ? 'untitled' : slug
}

function conflict(item: MutableItem, message: string): ContentApiError {
  return new ContentApiError('conflict', 409, [message], clone(item))
}

const invalid = (...messages: string[]): ContentApiError => new ContentApiError('invalid', 400, messages)
const notFound = (): ContentApiError => new ContentApiError('notFound', 404, [NOT_FOUND_MESSAGE])

function draftItem(
  id: string,
  overrides: Partial<MutableItem>,
  base: Partial<MutableItem> = {},
): MutableItem {
  const outlet = OUTLETS[0]
  if (!outlet) throw new Error('mock outlets missing')
  return {
    id,
    channelId: 'news',
    kind: 'article',
    outlet: refOf(outlet),
    slug: 'draft',
    permalink: contentPermalink('news', outlet.slug, 'draft'),
    state: null,
    headline: 'Untitled',
    dek: null,
    kicker: null,
    category: null,
    hero: null,
    publishedScenarioTime: null,
    updatedScenarioTime: null,
    featured: false,
    byline: null,
    bodyHtml: '',
    media: [],
    revisions: [],
    pairedPostId: null,
    alertId: null,
    payload: {},
    status: 'draft',
    origin: 'controller',
    actingHumanId: MOCK_ME,
    scheduledScenarioTime: null,
    lastError: null,
    publishedWallClock: null,
    background: false,
    featuredRank: null,
    injectId: null,
    externalSource: null,
    externalRef: null,
    revisionCount: 0,
    revisionLog: [],
    version: 1,
    ...base,
    ...overrides,
  }
}

function seed(): MutableItem[] {
  const published = MOCK_STAFF_CONTENT.map(item => clone(item))
  const draft = draftItem('f5b1a3c2-6d7e-4f80-9a1b-2c3d4e5f6b01', {
    headline: 'Shelter hours extended through the weekend',
    dek: 'Three county shelters will stay open overnight.',
    slug: 'shelter-hours-extended',
    permalink: contentPermalink('news', 'newsline-7', 'shelter-hours-extended'),
    bodyHtml: '<p>County officials said the three shelters will remain open through Sunday.</p>',
  })
  const scheduled = draftItem('f5b1a3c2-6d7e-4f80-9a1b-2c3d4e5f6b02', {
    headline: 'Boil-water advisory lifted for the east district',
    slug: 'boil-water-advisory-lifted',
    permalink: contentPermalink('news', 'newsline-7', 'boil-water-advisory-lifted'),
    bodyHtml: '<p>Testing shows the water is safe to drink again.</p>',
    status: 'scheduled',
    scheduledScenarioTime: '2026-12-02T18:00:00Z',
    version: 2,
  })
  const engine = draftItem('f5b1a3c2-6d7e-4f80-9a1b-2c3d4e5f6b03', {
    headline: 'Power restored to most of the north county',
    slug: 'power-restored-north-county',
    permalink: contentPermalink('news', 'newsline-7', 'power-restored-north-county'),
    bodyHtml: '<p>Crews restored power to most customers overnight.</p>',
    origin: 'engine',
    actingHumanId: 'engine',
  })
  return [engine, scheduled, draft, ...published]
}

let items: MutableItem[] = seed()
let counter = 0
let pendingFailure: ContentApiError | null = null

type MockItemSource = () => readonly ChannelContentStaffDto[]

const itemSources: MockItemSource[] = []

/**
 * Registers demo items that exist by id before anything has listed them (the weather timeline's,
 * so a reload of `?item=` finds them). Consulted only when a lookup by id misses: the seed and the
 * list are unchanged until then.
 */
export function registerMockItemSource(source: MockItemSource): void {
  itemSources.push(source)
}

function find(id: string): MutableItem {
  let item = items.find(candidate => candidate.id === id)
  if (!item) {
    for (const source of itemSources) {
      const rows = source()
      if (rows.some(row => row.id === id)) mockAddItems(rows)
    }
    item = items.find(candidate => candidate.id === id)
  }
  if (!item) throw notFound()
  return item
}

function nowIso(): string {
  return scenarioNow().toISOString()
}

function outletFor(body: ContentWriteRequest): StaffOutletDto {
  const outlet = OUTLETS.find(candidate => candidate.id === body.outletId)
  if (!outlet || outlet.channelId !== KIND_CHANNEL[body.kind]) {
    throw invalid('outletId must name an enabled outlet of this kind\'s channel.')
  }
  return outlet
}

function validateWrite(body: ContentWriteRequest): StaffOutletDto {
  const problems: string[] = []
  if (body.headline.trim() === '') problems.push('headline is required.')
  if (body.headline.length > 200) problems.push('headline must be 200 characters or fewer.')
  if (problems.length > 0) throw invalid(...problems)
  return outletFor(body)
}

/** Applies a write body's fields onto an item (PUT-replace), bumping nothing. */
function applyFields(item: MutableItem, body: ContentWriteRequest, outlet: StaffOutletDto): void {
  item.outlet = refOf(outlet)
  item.channelId = outlet.channelId
  item.headline = body.headline.trim()
  item.dek = body.dek
  item.kicker = body.kicker
  item.category = body.category
  item.byline = body.bylineName ? { name: body.bylineName, personaId: body.bylinePersonaId } : null
  item.bodyHtml = body.bodyHtml
  item.payload = clone(body.payload)
  item.background = body.background
  if (isContentChannelId(outlet.channelId)) {
    item.permalink = contentPermalink(outlet.channelId, outlet.slug, item.slug)
  }
}

type RevisionKind = 'edit' | 'update' | 'correction' | 'silent_rewrite'

function stampRevision(item: MutableItem, kind: RevisionKind, note: string | null): void {
  item.revisionCount += 1
  const entry = { number: item.revisionCount, kind, scenarioTime: nowIso(), note }
  item.revisionLog = [...item.revisionLog, entry]
  if (kind === 'update' || kind === 'correction') {
    item.revisions = [
      ...item.revisions,
      { number: item.revisionCount, kind, scenarioTime: nowIso(), note },
    ]
  }
}

function toParticipant(item: MutableItem): ContentPreviewDto {
  if (item.status === 'retracted') {
    return {
      id: item.id,
      channelId: item.channelId,
      kind: item.kind,
      outlet: item.outlet,
      slug: item.slug,
      permalink: item.permalink,
      state: 'retracted',
      retractedScenarioTime: nowIso(),
    }
  }
  const dto: ChannelContentDto = {
    id: item.id,
    channelId: item.channelId,
    kind: item.kind,
    outlet: item.outlet,
    slug: item.slug,
    permalink: item.permalink,
    state: 'published',
    headline: item.headline,
    dek: item.dek,
    kicker: item.kicker,
    category: item.category,
    hero: item.hero,
    publishedScenarioTime: item.publishedScenarioTime ?? item.scheduledScenarioTime ?? nowIso(),
    updatedScenarioTime: item.updatedScenarioTime,
    featured: item.featuredRank !== null,
    byline: item.byline,
    bodyHtml: item.bodyHtml,
    media: item.media,
    revisions: item.revisions.map(revision => ({
      number: revision.number,
      kind: revision.kind === 'correction' ? 'correction' : 'update',
      scenarioTime: revision.scenarioTime,
      note: revision.note,
    })),
    pairedPostId: item.pairedPostId,
    alertId: item.alertId,
    payload: clone(item.payload),
  }
  return dto
}

/** Consumes a failure queued by a test (`failNext`), once. */
function maybeFail(): void {
  if (pendingFailure) {
    const failure = pendingFailure
    pendingFailure = null
    throw failure
  }
}

async function run<T>(work: () => T): Promise<T> {
  await Promise.resolve()
  maybeFail()
  return clone(work())
}

function expectVersion(item: MutableItem, version: number): void {
  if (item.version !== version) throw conflict(item, STALE_MESSAGE)
}

function publishNow(item: MutableItem): void {
  item.status = 'published'
  item.state = 'published'
  item.publishedScenarioTime = nowIso()
  item.publishedWallClock = new Date().toISOString()
  item.scheduledScenarioTime = null
  item.lastError = null
  item.featured = item.featuredRank !== null
  item.version += 1
}

function illegal(item: MutableItem, action: string): ContentApiError {
  return conflict(item, `Cannot ${action} an item that is ${item.status}.`)
}

export const contentMock: ContentService = {
  list: filters => run(() => items
    .filter(item => !filters.channel || item.channelId === filters.channel)
    .filter(item => !filters.status || item.status === filters.status)
    .filter(item => !filters.outletId || item.outlet.id === filters.outletId)
    .filter(item => !filters.kind || item.kind === filters.kind)),
  get: id => run(() => find(id)),
  preview: id => run(() => toParticipant(find(id))),
  outlets: () => run(() => OUTLETS),
  addDefaultOutlets: channelId => run(() => {
    // Press: the server's catalog default is The Wire Room (a channel with newsrooms may lack it).
    const press = channelId === 'press'
    if (OUTLETS.some(outlet => outlet.channelId === channelId
      && (!press || (outlet.slug === WIRE_ROOM_SLUG && outlet.parentOutletId === null)))) return []
    const outlet: StaffOutletDto = {
      id: `mock-default-${channelId}`,
      channelId: channelId as StaffOutletDto['channelId'],
      slug: press ? WIRE_ROOM_SLUG : `${channelId}-desk`,
      name: press ? 'The Wire Room' : `Standard ${channelId} outlet`,
      tagline: null,
      logo: null,
      categories: [],
      skinKey: '',
      skinOverrides: null,
      homeRoute: `/${channelId}`,
      parentOutletId: null,
      pairedPersonaId: null,
      logoMediaId: null,
      enabled: true,
      sortOrder: OUTLETS.length,
      version: 1,
    }
    OUTLETS.push(outlet)
    return [outlet]
  }),
  create: body => run(() => {
    const outlet = validateWrite(body)
    counter += 1
    const id = `f5b1a3c2-6d7e-4f80-9a1b-0000000000${String(counter).padStart(2, '0')}`
    const item = draftItem(id, { kind: body.kind, slug: slugOf(body.headline) })
    applyFields(item, body, outlet)
    item.featuredRank = body.featuredRank
    items = [item, ...items]
    return item
  }),
  update: (id, body) => run(() => {
    const item = find(id)
    expectVersion(item, body.version)
    if (item.status !== 'draft' && item.status !== 'scheduled') throw illegal(item, 'edit')
    const outlet = validateWrite(body)
    applyFields(item, body, outlet)
    item.featuredRank = body.featuredRank
    stampRevision(item, 'edit', null)
    item.version += 1
    return item
  }),
  remove: id => run(() => {
    find(id)
    items = items.filter(item => item.id !== id)
    return undefined
  }).then((): readonly string[] => []),
  publish: (id, options: PublishOptions | null) => run(() => {
    const item = find(id)
    if (item.status !== 'draft' && item.status !== 'scheduled') throw illegal(item, 'publish')
    publishNow(item)
    const warnings: string[] = []
    if (options?.pairedPost) {
      const outlet = OUTLETS.find(candidate => candidate.id === item.outlet.id)
      if (!outlet?.pairedPersonaId) warnings.push('The outlet has no paired Social account; no post was made.')
    }
    return { item, sideEffectWarnings: warnings }
  }),
  schedule: (id, body: ContentScheduleBody) => run(() => {
    const item = find(id)
    if (item.status !== 'draft') throw illegal(item, 'schedule')
    const at = new Date(body.scenarioTime)
    if (Number.isNaN(at.getTime())) throw invalid('scenarioTime must be an ISO-8601 instant.')
    if (at.getTime() < scenarioNow().getTime()) throw invalid(SCHEDULE_PAST_MESSAGE)
    item.status = 'scheduled'
    item.scheduledScenarioTime = at.toISOString()
    item.lastError = null
    item.version += 1
    return item
  }),
  unschedule: id => run(() => {
    const item = find(id)
    if (item.status !== 'scheduled') throw illegal(item, 'unschedule')
    item.status = 'draft'
    item.scheduledScenarioTime = null
    item.version += 1
    return item
  }),
  retract: id => run(() => {
    const item = find(id)
    if (item.status !== 'published') throw illegal(item, 'retract')
    item.status = 'retracted'
    item.state = 'retracted'
    item.version += 1
    return item
  }),
  restore: id => run(() => {
    const item = find(id)
    if (item.status !== 'retracted') throw illegal(item, 'restore')
    item.status = 'published'
    item.state = 'published'
    item.version += 1
    return item
  }),
  revise: (id, body: ContentReviseBody) => run(() => {
    const item = find(id)
    if (item.status !== 'published') throw illegal(item, 'revise')
    expectVersion(item, body.fields.version)
    if (body.kind !== 'silent_rewrite' && (body.note ?? '').trim() === '') {
      throw invalid(`A note is required for a ${body.kind}.`)
    }
    const outlet = validateWrite(body.fields)
    // Like the server: a published item's featured rank belongs to feature / reorder.
    applyFields(item, { ...body.fields, featuredRank: item.featuredRank }, outlet)
    stampRevision(item, body.kind, body.note?.trim() || null)
    if (body.touchUpdatedStamp !== false) item.updatedScenarioTime = nowIso()
    item.version += 1
    return item
  }),
  feature: (id, rank) => run(() => {
    const item = find(id)
    if (item.status !== 'published') throw illegal(item, 'feature')
    item.featuredRank = rank
    item.featured = rank !== null
    item.version += 1
    return item
  }),
}

/**
 * Mock of the staff `POST /api/content-items/feature/reorder` (portal story 22): the listed items
 * get ranks 1..n, every other featured published or retracted item of the channel leaves the slot,
 * and nothing is applied unless every id is a published item of the channel. Mock mode only.
 */
export function mockReorderFeatured(ids: readonly string[], channelId: string): Promise<void> {
  return run(() => {
    if (ids.length > 50) throw invalid('ids may list at most 50 items.')
    const listed = ids.map(find)
    const stale = listed.find(item => item.status !== 'published')
    if (stale) throw illegal(stale, 'feature')
    if (listed.some(item => item.channelId !== channelId)) {
      throw invalid(`ids must all be items of the ${channelId} channel.`)
    }
    for (const item of items) {
      if (item.channelId !== channelId) continue
      if (item.status !== 'published' && item.status !== 'retracted') continue
      const position = ids.indexOf(item.id)
      const rank = position < 0 ? null : position + 1
      if (rank === null && item.featuredRank === null) continue
      item.featuredRank = rank
      item.featured = rank !== null
      item.version += 1
    }
    return undefined
  })
}

/** TEST / DEV controls over the mock "server". Not part of the product surface. */
export const contentMockControls = {
  /** Queues ONE failure for the next call (any method), then clears. */
  failNext(error: ContentApiError): void {
    pendingFailure = error
  },
  /**
   * Applies a change as if another controller made it: bumps the version under the caller's feet.
   */
  touchBehindBack(id: string): void {
    const item = items.find(candidate => candidate.id === id)
    if (item) item.version += 1
  },
  /**
   * What the scheduled-publish runner does to an item it can't publish: back to draft, the schedule
   * cleared, and the reason in `lastError` in the server's exact wording (#1008).
   */
  failSchedule(id: string, reason: string): void {
    const item = items.find(candidate => candidate.id === id)
    if (!item?.scheduledScenarioTime) throw new Error(`no scheduled item ${id}`)
    const due = new Date(item.scheduledScenarioTime).toISOString().replace('.000Z', 'Z')
    item.status = 'draft'
    item.scheduledScenarioTime = null
    item.lastError = `Scheduled publish for ${due} was refused: ${reason}`
    item.version += 1
  },
  /** A snapshot of the stored items, for assertions. */
  snapshot(): readonly MutableItem[] {
    return clone(items)
  },
}

/**
 * Adds demo items that are not already stored (the weather timeline mock, weather story 12). Mock
 * mode only; a reset drops them with everything else.
 */
export function mockAddItems(rows: readonly ChannelContentStaffDto[]): void {
  const known = new Set(items.map(item => item.id))
  items = [...items, ...rows.filter(row => !known.has(row.id)).map(row => clone(row))]
}

/** Restores the seed data and clears any queued failure. */
export function resetContentMock(): void {
  items = seed()
  counter = 0
  pendingFailure = null
  OUTLETS.length = SEEDED_OUTLET_COUNT
}

/**
 * Mock of the staff `POST /api/outlets` for a press newsroom (press-room story 13): appends the
 * outlet so the next `outlets()` read lists it, like the live server. Mock mode only.
 */
export function mockCreateOutlet(
  fields: Pick<StaffOutletDto, 'slug' | 'name' | 'parentOutletId' | 'pairedPersonaId' | 'skinKey'>,
): StaffOutletDto {
  const outlet: StaffOutletDto = {
    id: `mock-newsroom-created-${OUTLETS.length}`,
    channelId: 'press',
    tagline: null,
    logo: null,
    categories: [],
    skinOverrides: null,
    homeRoute: `/press/${fields.slug}`,
    logoMediaId: null,
    enabled: true,
    sortOrder: OUTLETS.length,
    version: 1,
    ...fields,
  }
  OUTLETS.push(outlet)
  return outlet
}
