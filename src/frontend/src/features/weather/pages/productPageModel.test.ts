/**
 * Weather story 09 (#760): the permalink page's pure model. The standing rules mirror story 03
 * "Rules the client mirrors" (sticky `cancelled` / `supersededBy`, a cancel is a notice, the window
 * recomputed only with a real scenario instant) and never say "in effect" for a product the page
 * could not place.
 */
import { describe, expect, it } from 'vitest'
import {
  WEATHER_SITE_CANCELLED_PRODUCT,
  WEATHER_SITE_CANCEL_NOTICE_PRODUCT,
  WEATHER_SITE_EXPIRED_PRODUCT,
  WEATHER_SITE_FIXTURE,
  WEATHER_SITE_PENDING_PRODUCT,
  WEATHER_SITE_SUPERSEDED_PRODUCT,
  WEATHER_SITE_WARNING_PRODUCT,
  WEATHER_SITE_WATCH_PRODUCT,
  type WeatherSiteProductDto,
} from '@/features/weather/contract'
import {
  findProductRow,
  productStanding,
  relatedLinks,
  safeWeatherPermalink,
  statusZoneCandidates,
  titleizeSlug,
  visibleRevisions,
  zoneNamesFor,
} from './productPageModel'

const NOW = new Date('2026-12-02T14:40:00Z')
const asProduct = (row: WeatherSiteProductDto) => ({
  id: row.summary.id,
  permalink: row.summary.permalink,
  headline: row.summary.headline,
  publishedScenarioTime: row.summary.publishedScenarioTime,
  payload: row.summary.payload,
})
type Row = WeatherSiteProductDto
const ROWS = WEATHER_SITE_FIXTURE.products
const standing = (
  row: Row | null,
  source: Row,
  now: Date | null,
  siteConfirmed = row !== null,
) => productStanding({ product: asProduct(source), row, siteConfirmed, scenarioNow: now })

describe('productStanding with a confirmed row', () => {
  it('recomputes pending / active / expired from the window under a real clock', () => {
    expect(standing(WEATHER_SITE_WARNING_PRODUCT, WEATHER_SITE_WARNING_PRODUCT, NOW).kind).toBe('active')
    const pending = standing(WEATHER_SITE_PENDING_PRODUCT, WEATHER_SITE_PENDING_PRODUCT, NOW)
    expect(pending.kind).toBe('pending')
    expect(pending.countdownMs).toBe(80 * 60_000)
    expect(standing(WEATHER_SITE_EXPIRED_PRODUCT, WEATHER_SITE_EXPIRED_PRODUCT, NOW).kind).toBe('expired')
  })

  it('cancelled is sticky: a window that says active never overrides it', () => {
    expect(standing(WEATHER_SITE_CANCELLED_PRODUCT, WEATHER_SITE_CANCELLED_PRODUCT, NOW).kind).toBe('cancelled')
    expect(standing(WEATHER_SITE_CANCELLED_PRODUCT, WEATHER_SITE_CANCELLED_PRODUCT, null).kind).toBe('cancelled')
  })

  it('supersededBy is sticky: replaced, whatever the window says', () => {
    expect(WEATHER_SITE_SUPERSEDED_PRODUCT.supersededBy).not.toBeNull()
    expect(standing(WEATHER_SITE_SUPERSEDED_PRODUCT, WEATHER_SITE_SUPERSEDED_PRODUCT, NOW).kind).toBe('replaced')
    expect(standing(WEATHER_SITE_SUPERSEDED_PRODUCT, WEATHER_SITE_SUPERSEDED_PRODUCT, null).kind).toBe('replaced')
  })

  it('a cancel product is a notice, never in force', () => {
    expect(standing(WEATHER_SITE_CANCEL_NOTICE_PRODUCT, WEATHER_SITE_CANCEL_NOTICE_PRODUCT, NOW).kind).toBe('notice')
  })

  it('with no scenario instant the server state stands (no wall clock, no countdown)', () => {
    expect(standing(WEATHER_SITE_PENDING_PRODUCT, WEATHER_SITE_PENDING_PRODUCT, null))
      .toEqual({ kind: 'pending', countdownMs: null })
    expect(standing(WEATHER_SITE_WARNING_PRODUCT, WEATHER_SITE_WARNING_PRODUCT, null).kind).toBe('active')
  })

  it('uses the CONFIRMED item payload for the window, the row for the sticky state', () => {
    const stretched = {
      ...asProduct(WEATHER_SITE_WARNING_PRODUCT),
      payload: { ...WEATHER_SITE_WARNING_PRODUCT.summary.payload, expiresScenarioTime: '2026-12-02T14:00:00Z' },
    }
    const row = WEATHER_SITE_WARNING_PRODUCT
    expect(productStanding({ product: stretched, row, siteConfirmed: true, scenarioNow: NOW }).kind)
      .toBe('expired')
  })
})

describe('productStanding without a row, no confirmed read (never "in effect")', () => {
  it('is unconfirmed when the window is open or the clock is unknown', () => {
    expect(standing(null, WEATHER_SITE_WARNING_PRODUCT, NOW).kind).toBe('unconfirmed')
    expect(standing(null, WEATHER_SITE_WARNING_PRODUCT, null).kind).toBe('unconfirmed')
    expect(standing(null, WEATHER_SITE_PENDING_PRODUCT, NOW).kind).toBe('unconfirmed')
  })

  it('is expired once a real clock is past the expiry, and a notice for a cancel', () => {
    expect(standing(null, WEATHER_SITE_EXPIRED_PRODUCT, NOW).kind).toBe('expired')
    expect(standing(null, WEATHER_SITE_CANCEL_NOTICE_PRODUCT, NOW).kind).toBe('notice')
  })
})

describe('productStanding with a confirmed read that does not list the product', () => {
  it('is not-current (the server never leaves an in-force product off), never in effect', () => {
    expect(standing(null, WEATHER_SITE_WARNING_PRODUCT, NOW, true).kind).toBe('not-current')
    expect(standing(null, WEATHER_SITE_WARNING_PRODUCT, null, true).kind).toBe('not-current')
    expect(standing(null, WEATHER_SITE_PENDING_PRODUCT, NOW, true).kind).toBe('not-current')
  })

  it('keeps EXPIRED and CANCELLATION NOTICE as they are', () => {
    expect(standing(null, WEATHER_SITE_EXPIRED_PRODUCT, NOW, true).kind).toBe('expired')
    expect(standing(null, WEATHER_SITE_CANCEL_NOTICE_PRODUCT, NOW, true).kind).toBe('notice')
  })
})

describe('findProductRow', () => {
  it('needs the same id AND permalink', () => {
    const watch = WEATHER_SITE_WATCH_PRODUCT.summary
    expect(findProductRow(WEATHER_SITE_FIXTURE.products, watch)).toBe(WEATHER_SITE_WATCH_PRODUCT)
    expect(findProductRow(WEATHER_SITE_FIXTURE.products, { ...watch, id: 'other' })).toBeNull()
    expect(findProductRow(WEATHER_SITE_FIXTURE.products, { ...watch, permalink: '/weather/weather-desk/x' }))
      .toBeNull()
  })
})

describe('safeWeatherPermalink', () => {
  it.each([
    ['/weather/weather-desk/tornado-watch-1', true],
    ['https://evil.example/weather/weather-desk/x', false],
    ['//evil.example/weather/a', false],
    ['/weather/../x/y', false],
    ['/weather/weather-desk/x/y', false],
    ['/news/newsline-7/story', false],
    ['/weather\\weather-desk/x', false],
    ['/weather/weather-desk/x?next=https://evil', false],
    ['', false],
  ])('%s -> %s', (value, linked) => {
    expect(safeWeatherPermalink(value) !== null).toBe(linked)
  })
  it('is null for null and undefined', () => {
    expect(safeWeatherPermalink(null)).toBeNull()
    expect(safeWeatherPermalink(undefined)).toBeNull()
  })
})

describe('relatedLinks', () => {
  it('forward: Replaced by / Cancelled by, with the headline when listed, else a generic phrase', () => {
    const superseded = WEATHER_SITE_SUPERSEDED_PRODUCT
    const [byUpgrade] = relatedLinks(superseded.summary, superseded, ROWS)
    expect(byUpgrade?.text).toBe(`Replaced by ${WEATHER_SITE_WARNING_PRODUCT.summary.headline}`)
    const [unlisted] = relatedLinks(superseded.summary, superseded, [])
    expect(unlisted?.text).toBe('Replaced by a newer product')
    const cancelled = WEATHER_SITE_CANCELLED_PRODUCT
    const [byCancel] = relatedLinks(cancelled.summary, cancelled, ROWS)
    expect(byCancel?.text).toMatch(/^Cancelled by /)
  })

  it('backward: Updates / Upgrades / Cancels', () => {
    const upgrade = relatedLinks(WEATHER_SITE_WARNING_PRODUCT.summary, null, ROWS)
    expect(upgrade).toHaveLength(1)
    expect(upgrade[0]?.text).toMatch(/^Upgrades /)
    const notice = WEATHER_SITE_CANCEL_NOTICE_PRODUCT
    const cancel = relatedLinks(notice.summary, null, ROWS)
    expect(cancel[0]?.text).toMatch(/^Cancels /)
    expect(relatedLinks(WEATHER_SITE_WATCH_PRODUCT.summary, null, [])).toEqual([])
  })

  it('drops a link whose permalink is not a host-relative weather path', () => {
    const row: WeatherSiteProductDto = {
      ...WEATHER_SITE_SUPERSEDED_PRODUCT,
      supersededBy: { permalink: 'https://evil.example/x', action: 'update' },
    }
    expect(relatedLinks(WEATHER_SITE_WATCH_PRODUCT.summary, row, [])).toEqual([])
  })
})

describe('zones', () => {
  const zones = WEATHER_SITE_FIXTURE.zones
  it('resolves names and keeps a zone the list lacks, readably', () => {
    expect(zoneNamesFor(['kestrel-county-north', 'old-mill-district'], zones))
      .toEqual(['Northern Kestrel County', 'Old Mill District'])
    expect(zoneNamesFor(['harbor-point'], undefined)).toEqual(['Harbor Point'])
    expect(titleizeSlug('a--b')).toBe('A B')
  })
  it('lists the candidate zones in order: those the list has, or all when it is unavailable', () => {
    expect(statusZoneCandidates(['gone', 'harbor-point', 'kestrel-county-north'], zones))
      .toEqual(['harbor-point', 'kestrel-county-north'])
    expect(statusZoneCandidates(['gone'], zones)).toEqual([])
    expect(statusZoneCandidates(['gone', 'harbor-point'], undefined)).toEqual(['gone', 'harbor-point'])
    expect(statusZoneCandidates([], zones)).toEqual([])
  })
})

describe('visibleRevisions', () => {
  it('keeps update and correction, oldest first by number, and never a silent rewrite', () => {
    const revision = (number: number, kind: string) => ({
      number, kind: kind as 'update', scenarioTime: '2026-12-02T14:00:00Z', note: null,
    })
    const out = visibleRevisions([revision(3, 'correction'), revision(2, 'silent_rewrite'), revision(1, 'update')])
    expect(out.map(r => r.number)).toEqual([1, 3])
  })
})
