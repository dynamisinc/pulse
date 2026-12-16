/**
 * features/weather/mocks/weatherContentMock.ts
 * ---------------------------------------------------------------------------
 * Mock-mode permalink content for the Weather Desk (weather-source story 09, #760). The site
 * fixtures (`contract/site.fixtures.ts`) link every product and the forecast to
 * `/weather/weather-desk/{slug}`; the channels mock only knew one weather product, so those
 * links were dead in mock mode. This builds the FULL permalink read (the FC-3 content DTO) for
 * each of them from the same fixtures, so the site, the alert links and the permalink page agree,
 * and registers them with the channels mock's permalink-only registry
 * (`registerMockPermalinkContent`: they answer `GET /channels/weather/content/{outlet}/{slug}`
 * and nothing else, so the foundation's lists, alerts and tests are untouched).
 *
 *   - one entry per site product (ids and headlines match the site rows), narrative text per slug
 *   - the site's forecast, as a `forecast` item
 *   - `tornado-warning-2` carries one visible `update` and one `correction` revision
 *   - one RETRACTED product (`tornado-warning-0`), which serves the XC-010 tombstone shape
 *
 * Importing this module registers them (a side effect, harmless in a live build: the registry is
 * only read by the mock adapter). `weather/mocks/index.ts` imports it.
 *
 * FICTIONAL by rule (WX-001): the same invented places as the other fixtures.
 * World: both (data only).
 */

import { contentPermalink } from '@/features/channels/contract'
import type { ChannelContentDto, ChannelContentTombstoneDto } from '@/features/channels/contract'
import { registerMockPermalinkContent } from '@/features/channels/mocks/channelsMock'
import { WEATHER_SITE_FIXTURE } from '../contract/site.fixtures'
import type { WeatherSiteProductDto } from '../contract/site'
import type { ForecastDto, WeatherProductDto } from '../contract/types'

/** The plain-text narrative each mock product shows (the server cleans real ones). */
const NARRATIVES: Readonly<Record<string, string>> = {
  'tornado-warning-2':
    'At 8:15 AM, a storm capable of producing a tornado was located near Millbrook, moving northeast at 30 mph.',
  'flood-watch-1': 'Heavy rainfall is expected to cause flooding of low-lying areas through the afternoon.',
  'dense-fog-advisory-1': 'Dense fog is reducing visibility to one quarter mile or less in places.',
  'wind-advisory-1': 'Southerly winds of 25 to 35 mph are expected this afternoon.',
  'high-wind-advisory-0': 'Winds of 30 to 40 mph were observed overnight and have since eased.',
  'tornado-watch-2': 'Conditions are favorable for tornadoes in and near the watch area.',
  'flash-flood-warning-2': 'Heavy rain was falling over the area. Flooding of low-water crossings was likely.',
  'flash-flood-warning-2-cancel': 'The heavy rain has ended and the threat of flash flooding has passed.',
}

function fullProduct(row: WeatherSiteProductDto): WeatherProductDto {
  const { summary } = row
  const revised = summary.slug === 'tornado-warning-2'
  return {
    id: summary.id,
    channelId: 'weather',
    kind: 'weather_product',
    outlet: summary.outlet,
    slug: summary.slug,
    permalink: summary.permalink,
    state: 'published',
    headline: summary.headline,
    dek: summary.dek,
    kicker: summary.kicker,
    category: summary.category,
    hero: summary.hero,
    publishedScenarioTime: summary.publishedScenarioTime,
    updatedScenarioTime: revised ? '2026-12-02T08:32:00.0000000-06:00' : summary.updatedScenarioTime,
    featured: summary.featured,
    byline: null,
    bodyHtml: NARRATIVES[summary.slug] ?? summary.headline,
    media: [],
    revisions: revised
      ? [
        {
          number: 1,
          kind: 'update',
          scenarioTime: '2026-12-02T08:25:00.0000000-06:00',
          note: 'Updated the storm location and movement.',
        },
        {
          number: 2,
          kind: 'correction',
          scenarioTime: '2026-12-02T08:32:00.0000000-06:00',
          note: 'Corrected the end time to 10:30 AM.',
        },
      ]
      : [],
    pairedPostId: null,
    alertId: null,
    payload: summary.payload,
  }
}

function forecastItem(): ForecastDto | null {
  const { forecast, conditions, zone } = WEATHER_SITE_FIXTURE
  if (forecast === null || conditions === null) return null
  const slug = forecast.permalink.split('/').pop() ?? 'forecast-north-am'
  return {
    id: '5b2c9e10-7a41-4d3f-9c60-1a2b3c4d5f01',
    channelId: 'weather',
    kind: 'forecast',
    outlet: WEATHER_SITE_FIXTURE.products[0]?.summary.outlet ?? {
      id: '8c1d0b56-0f61-4c43-9a51-0b7d3c2e1a03',
      channelId: 'weather',
      slug: 'weather-desk',
      name: 'The Weather Desk',
      skinKey: 'weather-desk',
    },
    slug,
    permalink: forecast.permalink,
    state: 'published',
    headline: `Forecast for ${zone.name}`,
    dek: null,
    kicker: null,
    category: null,
    hero: null,
    publishedScenarioTime: forecast.issuedScenarioTime,
    updatedScenarioTime: null,
    featured: false,
    byline: null,
    bodyHtml: '',
    media: [],
    revisions: [],
    pairedPostId: null,
    alertId: null,
    payload: {
      zoneSlug: zone.slug,
      current: conditions,
      periods: forecast.periods,
      discussion: forecast.discussion,
      uncertaintyNote: forecast.uncertaintyNote,
    },
  }
}

/** A retracted product: its permalink serves the tombstone (no headline, no body). */
const RETRACTED: ChannelContentTombstoneDto = {
  id: '5b2c9e10-7a41-4d3f-9c60-1a2b3c4d5f02',
  channelId: 'weather',
  kind: 'weather_product',
  outlet: WEATHER_SITE_FIXTURE.products[0]?.summary.outlet ?? {
    id: '8c1d0b56-0f61-4c43-9a51-0b7d3c2e1a03',
    channelId: 'weather',
    slug: 'weather-desk',
    name: 'The Weather Desk',
    skinKey: 'weather-desk',
  },
  slug: 'tornado-warning-0',
  permalink: contentPermalink('weather', 'weather-desk', 'tornado-warning-0'),
  state: 'retracted',
  retractedScenarioTime: '2026-12-02T07:10:00.0000000-06:00',
}

const forecast = forecastItem()

/** Every mock permalink this module serves (also what the tests assert against). */
export const WEATHER_MOCK_PERMALINK_CONTENT = [
  ...WEATHER_SITE_FIXTURE.products.map(fullProduct),
  ...(forecast === null ? [] : [forecast]),
  RETRACTED,
] as const

/** The foundation read shape: the narrowed payload interface is spread to a plain object. */
function asRead(item: WeatherProductDto | ForecastDto | ChannelContentTombstoneDto) {
  return item.state === 'retracted' ? item : ({ ...item, payload: { ...item.payload } } as ChannelContentDto)
}

registerMockPermalinkContent(WEATHER_MOCK_PERMALINK_CONTENT.map(asRead))
