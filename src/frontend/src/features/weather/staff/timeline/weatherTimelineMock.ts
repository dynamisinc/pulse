/**
 * features/weather/staff/timeline/weatherTimelineMock.ts
 * ---------------------------------------------------------------------------
 * MOCK MODE ONLY: stands in for story 05's timeline read. STAFF world, no UI.
 *
 * The timeline is DERIVED from the content mock's weather items, so every row's id exists there and
 * "Open" (`/staff/content?item={id}`) works, and a follow-up draft created from a row appears in
 * the next read. The first read also adds a few demo items (a live warning, a scheduled forecast,
 * a draft whose scheduled publish was refused), timed around scenario now; the add is additive and
 * idempotent, so the content mock's own seed is unchanged for everyone who never opens the panel.
 * The same items are registered as a by-id source (loaded with the weather editors, `../register`),
 * so a reload or bookmark of `/staff/content?item={id}` finds them before any timeline read.
 *
 * The state / supersession / flag rules below imitate the server's for demo purposes only; the
 * panel never derives them itself.
 */

import { scenarioNow } from '@/core/clock'
import {
  contentPermalink,
  type ChannelContentStaffDto,
} from '@/features/channels/contract'
import { MOCK_STAFF_CONTENT } from '@/features/channels/mocks'
import {
  contentMock,
  mockAddItems,
  registerMockItemSource,
} from '@/features/controller/content/contentMock'
import { WEATHER_FORECAST_FIXTURE } from '../../contract/fixtures'
import {
  isWeatherTimelineItemDto,
  type WeatherTimelineDto,
  type WeatherTimelineFlag,
  type WeatherTimelineItemDto,
} from '../../contract/timeline'
import {
  isWeatherHazard,
  isWeatherProductAction,
  isWeatherProductType,
  WEATHER_SUPERSEDING_ACTIONS,
  type WeatherProductState,
} from '../../contract/vocabulary'

export const MOCK_TIMELINE_WARNING_ID = '7a1f0c34-2b5d-4e8a-9c10-5d6e7f8a9b01'
export const MOCK_TIMELINE_FORECAST_ID = '7a1f0c34-2b5d-4e8a-9c10-5d6e7f8a9b02'
export const MOCK_TIMELINE_REFUSED_ID = '7a1f0c34-2b5d-4e8a-9c10-5d6e7f8a9b03'

const HOUR_MS = 60 * 60 * 1000

function demoItems(): ChannelContentStaffDto[] {
  const base = MOCK_STAFF_CONTENT.find(item => item.kind === 'weather_product')
  if (!base) return []
  const now = scenarioNow().getTime()
  const at = (hours: number): string => new Date(now + hours * HOUR_MS).toISOString()
  const item = (
    id: string,
    slug: string,
    over: Partial<ChannelContentStaffDto>,
  ): ChannelContentStaffDto => ({
    ...base,
    id,
    slug,
    permalink: contentPermalink('weather', base.outlet.slug, slug),
    dek: null,
    bodyHtml: '',
    revisions: [],
    revisionLog: [],
    revisionCount: 0,
    pairedPostId: null,
    alertId: null,
    publishedScenarioTime: null,
    updatedScenarioTime: null,
    publishedWallClock: null,
    scheduledScenarioTime: null,
    lastError: null,
    state: null,
    status: 'draft',
    origin: 'controller',
    injectId: null,
    featured: false,
    featuredRank: null,
    version: 1,
    ...over,
  })
  const product = (hazard: string) => ({
    productType: 'warning',
    hazard,
    action: 'new',
    supersedesContentId: null,
    zoneSlugs: ['kestrel-county-north', 'harbor-point'],
    effectiveScenarioTime: at(-1),
    expiresScenarioTime: at(3),
    ibw: {
      what: 'Radar-indicated storm.',
      where: 'Northern Kestrel County and Harbor Point.',
      when: 'For the next three hours.',
      impacts: 'Flying debris and damaged roofs.',
    },
    actions: ['Take shelter in an interior room.'],
  })
  return [
    item(MOCK_TIMELINE_WARNING_ID, 'timeline-tornado-warning', {
      headline: 'Tornado Warning for northern Kestrel County and Harbor Point',
      status: 'published',
      state: 'published',
      publishedScenarioTime: at(-1),
      payload: product('tornado'),
    }),
    item(MOCK_TIMELINE_FORECAST_ID, 'timeline-forecast', {
      kind: 'forecast',
      headline: 'Forecast for northern Kestrel County',
      status: 'scheduled',
      scheduledScenarioTime: at(2),
      payload: { ...WEATHER_FORECAST_FIXTURE.payload },
    }),
    item(MOCK_TIMELINE_REFUSED_ID, 'timeline-wind-warning', {
      headline: 'High Wind Warning for Harbor Point',
      lastError: `Scheduled publish for ${at(-0.5)} was refused: `
        + 'This weather product names a zone that no longer exists: Old Mill.',
      payload: product('high_wind'),
    }),
  ]
}

registerMockItemSource(demoItems)

const textOf = (value: unknown): string | null => (typeof value === 'string' ? value : null)

function zonesOf(payload: ChannelContentStaffDto['payload']): string[] {
  const list = Array.isArray(payload.zoneSlugs) ? payload.zoneSlugs : [payload.zoneSlug]
  return list.filter((slug): slug is string => typeof slug === 'string')
}

function timeOf(item: ChannelContentStaffDto): string | null {
  if (item.status === 'published' || item.status === 'retracted') return item.publishedScenarioTime
  return item.scheduledScenarioTime
}

function supersederOf(
  target: ChannelContentStaffDto,
  all: readonly ChannelContentStaffDto[],
): WeatherTimelineItemDto['supersededBy'] {
  for (const other of all) {
    if (other.status !== 'published' || other.payload.supersedesContentId !== target.id) continue
    const action = WEATHER_SUPERSEDING_ACTIONS.find(entry => entry === other.payload.action)
    if (action) return { id: other.id, action }
  }
  return null
}

function stateOf(
  item: ChannelContentStaffDto,
  superseder: WeatherTimelineItemDto['supersededBy'],
  now: number,
): WeatherProductState | null {
  if (item.kind !== 'weather_product' || item.status !== 'published') return null
  if (superseder?.action === 'cancel') return 'cancelled'
  const expires = Date.parse(textOf(item.payload.expiresScenarioTime) ?? '')
  if (now >= expires) return 'expired'
  const effective = Date.parse(textOf(item.payload.effectiveScenarioTime) ?? '')
  return now < effective ? 'pending' : 'active'
}

export async function readMockWeatherTimeline(): Promise<WeatherTimelineDto> {
  mockAddItems(demoItems())
  const filters = { channel: 'weather', outletId: '', status: '', kind: '' } as const
  const [all, outlets] = await Promise.all([contentMock.list(filters), contentMock.outlets()])
  const now = scenarioNow().getTime()
  const disabled = new Set(outlets.filter(outlet => !outlet.enabled).map(outlet => outlet.id))

  const items = all.flatMap((item): WeatherTimelineItemDto[] => {
    if (item.kind !== 'weather_product' && item.kind !== 'forecast') return []
    const isProduct = item.kind === 'weather_product'
    const { productType, hazard, action, supersedesContentId } = item.payload
    const supersededBy = supersederOf(item, all)
    const scenarioTime = timeOf(item)
    const flags: WeatherTimelineFlag[] = []
    if (item.status === 'published') {
      if (item.injectId === null && item.origin === 'controller') flags.push('manual')
      if (scenarioTime !== null && Date.parse(scenarioTime) > now) flags.push('ahead_of_clock')
    }
    if (disabled.has(item.outlet.id)) flags.push('disabled_outlet')
    const row: WeatherTimelineItemDto = {
      id: item.id,
      kind: item.kind,
      productType: isProduct && isWeatherProductType(productType) ? productType : null,
      hazard: isProduct && isWeatherHazard(hazard) ? hazard : null,
      action: isProduct && isWeatherProductAction(action) ? action : null,
      zones: zonesOf(item.payload),
      headline: item.headline,
      status: item.status,
      scenarioTime,
      state: stateOf(item, supersededBy, now),
      supersedesContentId: textOf(supersedesContentId) || null,
      supersededBy,
      lastError: item.lastError,
      flags,
    }
    return isWeatherTimelineItemDto(row) ? [row] : []
  })
  const rank = (row: WeatherTimelineItemDto): number =>
    row.scenarioTime === null ? Number.MAX_SAFE_INTEGER : Date.parse(row.scenarioTime)
  items.sort((a, b) => rank(a) - rank(b))

  return {
    nowScenarioTime: new Date(now).toISOString(),
    // The mock has no separate wall clock; the panel never shows this one.
    nowWallClock: new Date(now).toISOString(),
    items,
    truncated: false,
  }
}
