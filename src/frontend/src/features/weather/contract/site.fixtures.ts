/**
 * features/weather/contract/site.fixtures.ts
 * ---------------------------------------------------------------------------
 * Canned `GET /api/weather/{site,summary,zones}` answers (weather-source story
 * 03, #754) for stories 08 (site home) and 10 (portal tile) and for the mock
 * adapter (`../mocks/weatherSiteMock.ts`). Typed against `site.ts` and run
 * through its guards (`site.test.ts`).
 *
 * SCENARIO: it is 2026-12-02 08:40 local (-06:00) = 14:40Z. The default zone
 * (`kestrel-county-north`) carries every product case a client must render:
 *   active warning   tornado-warning-2     (upgrade of the watch below)
 *   active watch     flood-watch-1
 *   active advisory  dense-fog-advisory-1
 *   pending          wind-advisory-1       (effective 16:00Z)
 *   expired          high-wind-advisory-0
 *   superseded       tornado-watch-2       (state active, `supersededBy` set, D-03-2)
 *   cancelled target flash-flood-warning-2 (state cancelled, `supersededBy` the cancel)
 *   cancel notice    flash-flood-warning-2-cancel (D-03-1: a notice, never in force)
 * The second zone (`harbor-point`) has no products and no forecast, so conditions is null too (the
 * server derives conditions from the forecast: both are null together).
 *
 * Two instant formats on purpose (D-03-5): server-stamped instants
 * (`nowScenarioTime`, `issuedScenarioTime`, `publishedScenarioTime`) use the
 * seven-fraction-digit round-trip format with the exercise offset; authored
 * payload instants (`effective*`, `expires*`, `observed*`) are `...Z`.
 * Compare as instants, never as strings.
 *
 * FICTIONAL by rule (WX-001): invented places, no real office or URL.
 *
 * World: both (data only).
 */

import { contentPermalink } from '@/features/channels/contract'
import { WEATHER_WATCH_FIXTURE } from './fixtures'
import type {
  WeatherSiteDto,
  WeatherSiteProductDto,
  WeatherSummaryDto,
} from './site'
import type { ForecastCurrent, WeatherProductProjection } from './types'
import type { WeatherProductState } from './vocabulary'
import type { WeatherZoneDto } from './zones'

const NORTH_ZONE: WeatherZoneDto = {
  slug: 'kestrel-county-north',
  name: 'Northern Kestrel County',
  kind: 'county',
  isDefault: true,
}
const HARBOR_ZONE: WeatherZoneDto = {
  slug: 'harbor-point',
  name: 'Harbor Point',
  kind: 'city',
  isDefault: false,
}

/** `GET /api/weather/zones`: the default zone first, then a second. */
export const WEATHER_ZONE_FIXTURES: readonly WeatherZoneDto[] = [NORTH_ZONE, HARBOR_ZONE]

/** The server scenario clock in the fixtures: 08:40 at -06:00 (14:40Z). */
export const WEATHER_SITE_NOW = '2026-12-02T08:40:00.0000000-06:00'

const NORTH = 'kestrel-county-north'
const outlet = WEATHER_WATCH_FIXTURE.outlet
let productSeq = 0

function product(
  slug: string,
  headline: string,
  publishedScenarioTime: string,
  state: WeatherProductState,
  payload: WeatherProductProjection,
  supersededBy: WeatherSiteProductDto['supersededBy'] = null,
): WeatherSiteProductDto {
  productSeq += 1
  return {
    summary: {
      id: `5b2c9e10-7a41-4d3f-9c60-1a2b3c4d5${String(productSeq).padStart(3, '0')}`,
      channelId: 'weather',
      kind: 'weather_product',
      outlet,
      slug,
      permalink: contentPermalink('weather', 'weather-desk', slug),
      state: 'published',
      headline,
      dek: null,
      kicker: null,
      category: null,
      hero: null,
      publishedScenarioTime,
      updatedScenarioTime: null,
      featured: false,
      payload,
    },
    state,
    supersededBy,
  }
}

const link = (slug: string): string => contentPermalink('weather', 'weather-desk', slug)

const tornadoIbw = {
  what: 'Radar-indicated tornado.',
  where: 'Northern Kestrel County, including Millbrook.',
  when: 'Until 10:30 AM.',
  impacts: 'Flying debris will be dangerous to those caught without shelter.',
}

/** Active warning: an upgrade that retires `tornado-watch-2`. */
export const WEATHER_SITE_WARNING_PRODUCT = product(
  'tornado-warning-2',
  'Tornado Warning for Northern Kestrel County until 10:30 AM',
  '2026-12-02T08:20:00.0000000-06:00',
  'active',
  {
    productType: 'warning',
    hazard: 'tornado',
    action: 'upgrade',
    supersedesPermalink: link('tornado-watch-2'),
    zoneSlugs: [NORTH],
    effectiveScenarioTime: '2026-12-02T14:20:00Z',
    expiresScenarioTime: '2026-12-02T15:30:00Z',
    ibw: tornadoIbw,
    actions: ['Move to an interior room on the lowest floor.'],
  },
)

/** Active watch. */
export const WEATHER_SITE_WATCH_PRODUCT = product(
  'flood-watch-1',
  'Flood Watch for Northern Kestrel County until 2 PM',
  '2026-12-02T07:00:00.0000000-06:00',
  'active',
  {
    productType: 'watch',
    hazard: 'flood',
    action: 'new',
    supersedesPermalink: null,
    zoneSlugs: [NORTH],
    effectiveScenarioTime: '2026-12-02T13:00:00Z',
    expiresScenarioTime: '2026-12-02T20:00:00Z',
    ibw: null,
    actions: ['Know your flood routes.'],
  },
)

/** Active advisory. */
export const WEATHER_SITE_ADVISORY_PRODUCT = product(
  'dense-fog-advisory-1',
  'Dense Fog Advisory until 10 AM',
  '2026-12-02T06:00:00.0000000-06:00',
  'active',
  {
    productType: 'advisory',
    hazard: 'dense_fog',
    action: 'new',
    supersedesPermalink: null,
    zoneSlugs: [NORTH],
    effectiveScenarioTime: '2026-12-02T12:00:00Z',
    expiresScenarioTime: '2026-12-02T16:00:00Z',
    ibw: null,
    actions: ['Slow down and use low-beam headlights.'],
  },
)

/** Pending: effective later than now. */
export const WEATHER_SITE_PENDING_PRODUCT = product(
  'wind-advisory-1',
  'Wind Advisory from 10 AM to 4 PM',
  '2026-12-02T08:00:00.0000000-06:00',
  'pending',
  {
    productType: 'advisory',
    hazard: 'high_wind',
    action: 'new',
    supersedesPermalink: null,
    zoneSlugs: [NORTH],
    effectiveScenarioTime: '2026-12-02T16:00:00Z',
    expiresScenarioTime: '2026-12-02T22:00:00Z',
    ibw: null,
    actions: [],
  },
)

/** Superseded by the upgrade: state stays time-based, `supersededBy` is sticky (D-03-2). */
export const WEATHER_SITE_SUPERSEDED_PRODUCT = product(
  'tornado-watch-2',
  'Tornado Watch for Northern Kestrel County until 1 PM',
  '2026-12-02T07:00:00.0000000-06:00',
  'active',
  {
    productType: 'watch',
    hazard: 'tornado',
    action: 'new',
    supersedesPermalink: null,
    zoneSlugs: [NORTH],
    effectiveScenarioTime: '2026-12-02T13:00:00Z',
    expiresScenarioTime: '2026-12-02T19:00:00Z',
    ibw: null,
    actions: ['Be ready to shelter.'],
  },
  { permalink: link('tornado-warning-2'), action: 'upgrade' },
)

/** Expired: its window has closed. */
export const WEATHER_SITE_EXPIRED_PRODUCT = product(
  'high-wind-advisory-0',
  'High Wind Advisory until 7 AM',
  '2026-12-02T01:00:00.0000000-06:00',
  'expired',
  {
    productType: 'advisory',
    hazard: 'high_wind',
    action: 'new',
    supersedesPermalink: null,
    zoneSlugs: [NORTH],
    effectiveScenarioTime: '2026-12-02T07:00:00Z',
    expiresScenarioTime: '2026-12-02T13:00:00Z',
    ibw: null,
    actions: [],
  },
)

/** A cancelled target: sticky `cancelled`, with the cancel notice as `supersededBy` (D-03-1). */
export const WEATHER_SITE_CANCELLED_PRODUCT = product(
  'flash-flood-warning-2',
  'Flash Flood Warning for Northern Kestrel County until 11 AM',
  '2026-12-02T07:50:00.0000000-06:00',
  'cancelled',
  {
    productType: 'warning',
    hazard: 'flash_flood',
    action: 'new',
    supersedesPermalink: null,
    zoneSlugs: [NORTH],
    effectiveScenarioTime: '2026-12-02T13:50:00Z',
    expiresScenarioTime: '2026-12-02T17:00:00Z',
    ibw: {
      what: 'Flash flooding caused by thunderstorms.',
      where: 'Northern Kestrel County, including Millbrook.',
      when: 'Until 11 AM.',
      impacts: 'Flooding of low-water crossings and small streams.',
    },
    actions: ['Turn around, do not drown.'],
  },
  { permalink: link('flash-flood-warning-2-cancel'), action: 'cancel' },
)

/** The cancel notice: a notice, never in force; its own state is time-based (D-03-1). */
export const WEATHER_SITE_CANCEL_NOTICE_PRODUCT = product(
  'flash-flood-warning-2-cancel',
  'Flash Flood Warning for Northern Kestrel County is cancelled',
  '2026-12-02T08:30:00.0000000-06:00',
  'active',
  {
    productType: 'warning',
    hazard: 'flash_flood',
    action: 'cancel',
    supersedesPermalink: link('flash-flood-warning-2'),
    zoneSlugs: [NORTH],
    effectiveScenarioTime: '2026-12-02T14:30:00Z',
    expiresScenarioTime: '2026-12-02T15:00:00Z',
    ibw: {
      what: 'The flash flood threat has ended.',
      where: 'Northern Kestrel County.',
      when: 'Effective now.',
      impacts: 'None expected.',
    },
    actions: [],
  },
)

const conditions: ForecastCurrent = {
  tempF: 60,
  condition: 'Partly Cloudy',
  conditionCode: 'partly_cloudy',
  windMph: 12,
  windDir: 'S',
  humidityPct: 74,
  observedScenarioTime: '2026-12-02T14:25:00Z',
}

/** The server's order: current group (severity, newest), then historic (newest first). */
const NORTH_PRODUCTS: readonly WeatherSiteProductDto[] = [
  WEATHER_SITE_WARNING_PRODUCT,
  WEATHER_SITE_WATCH_PRODUCT,
  WEATHER_SITE_PENDING_PRODUCT,
  WEATHER_SITE_ADVISORY_PRODUCT,
  WEATHER_SITE_CANCEL_NOTICE_PRODUCT,
  WEATHER_SITE_CANCELLED_PRODUCT,
  WEATHER_SITE_SUPERSEDED_PRODUCT,
  WEATHER_SITE_EXPIRED_PRODUCT,
]

const SEVERITY_RANK = { warning: 0, watch: 1, advisory: 2 } as const

/**
 * The server's `SiteOrder`: in-force active/pending products first (severity, then newest),
 * then the rest newest first. In force = not superseded, not `cancelled`, not a cancel notice.
 */
function serverOrder(rows: readonly WeatherSiteProductDto[]): WeatherSiteProductDto[] {
  const current = (p: WeatherSiteProductDto): boolean =>
    p.supersededBy === null &&
    p.state !== 'cancelled' &&
    p.summary.payload.action !== 'cancel' &&
    (p.state === 'active' || p.state === 'pending')
  const newest = (a: WeatherSiteProductDto, b: WeatherSiteProductDto): number =>
    Date.parse(b.summary.publishedScenarioTime) - Date.parse(a.summary.publishedScenarioTime)
  const now = rows
    .filter(current)
    .sort((a, b) =>
      SEVERITY_RANK[a.summary.payload.productType] - SEVERITY_RANK[b.summary.payload.productType] ||
      newest(a, b))
  return [...now, ...rows.filter(p => !current(p)).sort(newest)]
}

/** The default zone: every product case, plus a forecast with discussion and uncertainty. */
export const WEATHER_SITE_FIXTURE: WeatherSiteDto = {
  zone: NORTH_ZONE,
  zones: WEATHER_ZONE_FIXTURES,
  nowScenarioTime: WEATHER_SITE_NOW,
  conditions,
  forecast: {
    issuedScenarioTime: '2026-12-02T05:00:00.0000000-06:00',
    periods: [
      {
        label: 'This Afternoon',
        tempF: 74,
        hiF: null,
        loF: null,
        condition: 'Thunderstorms Likely',
        conditionCode: 'thunderstorms',
        precipPct: 70,
        windText: 'S 15 to 20 mph',
        detail: 'Thunderstorms likely after 1 PM. Some storms could be severe.',
      },
      {
        label: 'Tonight',
        tempF: null,
        hiF: 58,
        loF: 41,
        condition: 'Showers',
        conditionCode: 'showers',
        precipPct: 50,
        windText: 'NW 10 mph',
        detail: 'Showers ending after midnight.',
      },
    ],
    discussion: 'A strong cold front crosses the county this afternoon.',
    uncertaintyNote: 'Timing of the front could shift by two hours either way.',
    permalink: link('forecast-north-am'),
  },
  products: NORTH_PRODUCTS,
}

/** The second zone: no products, no forecast and so no conditions (the server's empty zone). */
export const WEATHER_SITE_EMPTY_ZONE_FIXTURE: WeatherSiteDto = {
  zone: HARBOR_ZONE,
  zones: WEATHER_ZONE_FIXTURES,
  nowScenarioTime: WEATHER_SITE_NOW,
  conditions: null,
  forecast: null,
  products: [],
}

/**
 * D-03-3: the exercise has no known scenario time. `nowScenarioTime` is null, states are
 * not time-based (`cancelled`, else `active`), and a client must not substitute the wall clock.
 */
export const WEATHER_SITE_NO_CLOCK_FIXTURE: WeatherSiteDto = {
  ...WEATHER_SITE_FIXTURE,
  nowScenarioTime: null,
  products: serverOrder(
    NORTH_PRODUCTS.map(p => ({
      ...p,
      state: p.state === 'cancelled' ? 'cancelled' : 'active',
    })),
  ),
}

/**
 * The default zone's summary: one warning; four alerts in effect or pending (warning, watch,
 * advisory, pending wind advisory); `top` set.
 */
export const WEATHER_SUMMARY_FIXTURE: WeatherSummaryDto = {
  zone: { slug: NORTH, name: 'Northern Kestrel County' },
  conditions,
  activeWarningCount: 1,
  activeAlertCount: 4,
  top: {
    headline: WEATHER_SITE_WARNING_PRODUCT.summary.headline,
    permalink: WEATHER_SITE_WARNING_PRODUCT.summary.permalink,
    productType: 'warning',
    state: 'active',
  },
}

/** A pending warning alone: in force, effective later, already on the alert bar (D-03-12). */
export const WEATHER_SUMMARY_PENDING_FIXTURE: WeatherSummaryDto = {
  zone: { slug: NORTH, name: 'Northern Kestrel County' },
  conditions,
  activeWarningCount: 1,
  activeAlertCount: 1,
  top: {
    headline: 'Tornado Warning for Northern Kestrel County from 10 AM',
    permalink: link('tornado-warning-3'),
    productType: 'warning',
    state: 'pending',
  },
}

/** A quiet zone: no active product, `top` null. */
export const WEATHER_SUMMARY_QUIET_FIXTURE: WeatherSummaryDto = {
  zone: { slug: 'harbor-point', name: 'Harbor Point' },
  conditions: null,
  activeWarningCount: 0,
  activeAlertCount: 0,
  top: null,
}

/** The answers the mock adapter gives, keyed by zone slug. */
export const WEATHER_SITE_FIXTURES_BY_ZONE: Readonly<Record<string, WeatherSiteDto>> = {
  [NORTH]: WEATHER_SITE_FIXTURE,
  'harbor-point': WEATHER_SITE_EMPTY_ZONE_FIXTURE,
}

export const WEATHER_SUMMARY_FIXTURES_BY_ZONE: Readonly<Record<string, WeatherSummaryDto>> = {
  [NORTH]: WEATHER_SUMMARY_FIXTURE,
  'harbor-point': WEATHER_SUMMARY_QUIET_FIXTURE,
}
