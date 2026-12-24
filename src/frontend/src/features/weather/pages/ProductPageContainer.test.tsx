/**
 * Weather story 09 (#760): the permalink page's data half. The real `useWeatherProduct` (over the
 * foundation's `useContentItem`), `useZones`, `useWeatherProductStatus`, story 03's real service
 * and the real page seam, with only the transport (a spy on the shared axios client) and the
 * realtime connection faked. One describe per acceptance criterion, then the Critical
 * fail-closed rules.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AxiosResponse } from 'axios'
import { resetExerciseClock, setExerciseClock } from '@/core/clock'
import { HubConnectionState } from '@/core/realtime/connection'
import { api } from '@/core/services/api'
import type { ChannelContentTombstoneDto, OutletDto } from '@/features/channels'
import {
  FakeConnection,
  axiosError,
  deferred,
  manualFrames,
  retractedFrame,
} from '@/features/channels/data/dataTestUtils'
import { MOCK_OUTLETS } from '@/features/channels/mocks'
import { mediaFixture, pinScenarioClock } from '@/features/channels/primitives/primitivesTestUtils'
import {
  WEATHER_SITE_FIXTURE,
  WEATHER_SITE_WARNING_PRODUCT,
  WEATHER_ZONE_FIXTURES,
  type ForecastDto,
  type WeatherProductDto,
  type WeatherSiteDto,
  type WeatherSiteProductDto,
} from '@/features/weather/contract'
import { WEATHER_MOCK_PERMALINK_CONTENT } from '@/features/weather/mocks'
import '@/features/weather/index'
import { resetZoneMemory } from '../hooks/weatherZoneMemory'
import { WeatherOutletContext } from '../layout/weatherOutletContext'
import { ProductPageContainer } from './ProductPageContainer'

vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'America/Chicago' }),
  useOptionalExerciseContext: () => undefined,
}))

const WEATHER = MOCK_OUTLETS.find(o => o.channelId === 'weather') as OutletDto
const NORTH = 'kestrel-county-north'
const BASE = '/weather/weather-desk/'

type ContentAnswer =
  | WeatherProductDto
  | ForecastDto
  | ChannelContentTombstoneDto
  | Record<string, unknown>
  | 'not-found'
  | 'error'
type Get = (url: string, config?: never) => Promise<AxiosResponse>
type SiteAnswer = WeatherSiteDto | 'not-found' | 'error'

let content: Record<string, ContentAnswer>
let site: Record<string, SiteAnswer>
let zonesAnswer: 'ok' | 'error'
let calls: string[]
const RUNAWAY_READS = 60

function mock(slug: string): ContentAnswer {
  const found = WEATHER_MOCK_PERMALINK_CONTENT.find(item => item.slug === slug)
  if (found === undefined) throw new Error(`no mock content for ${slug}`)
  return structuredClone(found) as ContentAnswer
}

function product(slug: string): WeatherProductDto {
  return mock(slug) as WeatherProductDto
}

function installTransport(): void {
  vi.spyOn(api, 'get').mockImplementation((async (url: string, config?: { params?: { zone?: string } }) => {
    calls.push(url)
    if (calls.length > RUNAWAY_READS) throw new Error('runaway read loop')
    const ok = (data: unknown) => ({ data: structuredClone(data), status: 200 }) as AxiosResponse
    if (url === '/weather/zones') {
      if (zonesAnswer === 'error') throw axiosError(500)
      return ok(WEATHER_ZONE_FIXTURES)
    }
    if (url === '/weather/site') {
      const answer = site[config?.params?.zone ?? NORTH]
      if (answer === undefined || answer === 'not-found') throw axiosError(404)
      if (answer === 'error') throw axiosError(500)
      return ok(answer)
    }
    const permalink = /^\/channels\/weather\/content\/([^/]+)\/([^/]+)$/.exec(url)
    if (permalink !== null) {
      const answer = content[permalink[2] as string]
      if (answer === undefined || answer === 'not-found') throw axiosError(404)
      if (answer === 'error') throw axiosError(500)
      return ok(answer)
    }
    throw new Error(`unexpected GET ${url}`)
  }) as unknown as typeof api.get)
}

beforeEach(() => {
  content = Object.fromEntries(
    WEATHER_MOCK_PERMALINK_CONTENT.map(item => [item.slug, structuredClone(item) as ContentAnswer]),
  )
  site = { [NORTH]: structuredClone(WEATHER_SITE_FIXTURE) }
  zonesAnswer = 'ok'
  calls = []
  pinScenarioClock('2026-12-02T14:40:00Z')
  resetZoneMemory()
  installTransport()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  resetExerciseClock()
})

interface Rig {
  readonly connection: FakeConnection
  readonly tick: () => void
  readonly client: QueryClient
}

let frames = manualFrames()

function mount(slug: string, client?: QueryClient) {
  frames = manualFrames()
  const rig: Rig = {
    connection: new FakeConnection(),
    tick: () => frames.tick(),
    client: client ?? new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  }
  const view = render(
    <QueryClientProvider client={rig.client}>
      <WeatherOutletContext.Provider value={WEATHER}>
        <MemoryRouter initialEntries={[`${BASE}${slug}`]}>
          <Routes>
            <Route
              path="/weather/:outletSlug/:contentSlug"
              element={(
                <ProductPageContainer
                  outletSlug="weather-desk"
                  contentSlug={slug}
                  stream={{ connection: rig.connection, scheduleFrame: frames.scheduleFrame }}
                />
              )}
            />
          </Routes>
        </MemoryRouter>
      </WeatherOutletContext.Provider>
    </QueryClientProvider>,
  )
  return { ...view, rig }
}

const standing = () => screen.getByTestId('weather-product-standing').getAttribute('data-standing')

describe('AC Product page anatomy (WX-010, D4-010)', () => {
  it('renders chip, verbatim headline, times, IBW, product text, zone names and the state banner', async () => {
    mount('tornado-warning-2')
    await screen.findByTestId('weather-product-page')
    const headline = WEATHER_SITE_WARNING_PRODUCT.summary.headline
    // One h1, and it is the headline the site, the alert and the post carry (D4-010).
    const h1s = screen.getAllByRole('heading', { level: 1 })
    expect(h1s).toHaveLength(1)
    expect(h1s[0]).toHaveTextContent(headline)
    expect(h1s[0]?.textContent).toBe(headline)
    expect(screen.getByTestId('weather-severity-chip')).toHaveTextContent('WARNING')
    expect(screen.getByTestId('weather-product-times')).toHaveTextContent(/Issued/)
    expect(screen.getByTestId('weather-ibw-grid')).toHaveTextContent('Radar-indicated tornado.')
    expect(document.querySelector('[data-testid="weather-product-text"], pre, [class*="text"]'))
      .not.toBeNull()
    expect(screen.getByTestId('weather-product-areas')).toHaveTextContent('Northern Kestrel County')
    expect(standing()).toBe('active')
    expect(document.title).toContain(headline)
    expect(screen.getByRole('main')).toBeInTheDocument()
  })

  it('keeps a zone the participant list no longer carries (soft-deleted) with a readable name', async () => {
    const item = product('flood-watch-1')
    content['flood-watch-1'] = {
      ...item,
      payload: { ...item.payload, zoneSlugs: [NORTH, 'old-mill-district'] },
    }
    mount('flood-watch-1')
    const areas = await screen.findByTestId('weather-product-areas')
    expect(within(areas).getAllByRole('listitem').map(li => li.textContent))
      .toEqual(['Northern Kestrel County', 'Old Mill District'])
  })

  it('still renders when the zones list cannot be read (names fall back to the slug)', async () => {
    zonesAnswer = 'error'
    mount('tornado-warning-2')
    const areas = await screen.findByTestId('weather-product-areas')
    expect(areas).toHaveTextContent('Kestrel County North')
  })

  it('sends no exercise id on any request (XC-001)', async () => {
    mount('tornado-warning-2')
    await screen.findByTestId('weather-product-page')
    expect(calls.length).toBeGreaterThanOrEqual(3)
    expect(JSON.stringify(vi.mocked(api.get).mock.calls)).not.toContain('ex-1')
  })
})

describe('AC Forecast permalink (WX-003)', () => {
  it('renders the forecast as issued, with a Current forecast link to the zone page', async () => {
    mount('forecast-north-am')
    await screen.findByTestId('weather-forecast-page')
    const forecast = mock('forecast-north-am') as ForecastDto
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(forecast.headline)
    expect(screen.getByText(/Issued/)).toBeInTheDocument()
    expect(screen.getByTestId('weather-current-forecast-link')).toHaveAttribute(
      'href',
      `/weather/zones/${NORTH}`,
    )
    expect(screen.getByTestId('weather-forecast-conditions')).toHaveTextContent('Partly Cloudy')
    expect(screen.getAllByTestId('weather-forecast-period')).toHaveLength(forecast.payload.periods.length)
    expect(screen.getByText('A strong cold front crosses the county this afternoon.')).toBeInTheDocument()
    expect(screen.getByText(/Timing of the front could shift/)).toBeInTheDocument()
    // A forecast has no state banner and needs no site read.
    expect(screen.queryByTestId('weather-product-standing')).toBeNull()
    expect(calls.filter(url => url === '/weather/site')).toEqual([])
  })

  it('omits an absent discussion and uncertainty note', async () => {
    const item = mock('forecast-north-am') as ForecastDto
    content['forecast-north-am'] = {
      ...item,
      payload: { ...item.payload, discussion: null, uncertaintyNote: null },
    }
    mount('forecast-north-am')
    await screen.findByTestId('weather-forecast-page')
    expect(screen.queryByText('Forecast discussion')).toBeNull()
    expect(screen.queryByText('Uncertainty')).toBeNull()
  })
})

describe('AC Supersession and revisions (WX-010, FC-3)', () => {
  it('an upgrade links back to what it upgrades, by permalink, with that product headline', async () => {
    mount('tornado-warning-2')
    const nav = await screen.findByRole('navigation', { name: 'Related products' })
    const link = within(nav).getByRole('link')
    expect(link).toHaveAttribute('href', `${BASE}tornado-watch-2`)
    expect(link.textContent).toMatch(/^Upgrades /)
    expect(link.textContent).toContain(WEATHER_SITE_FIXTURE.products
      .find(p => p.summary.slug === 'tornado-watch-2')?.summary.headline)
  })

  it('a replaced product says so, links to what replaced it, and is never IN EFFECT', async () => {
    mount('tornado-watch-2')
    await screen.findByTestId('weather-product-page')
    expect(standing()).toBe('replaced')
    expect(screen.getByTestId('weather-product-standing')).toHaveTextContent('REPLACED BY A NEWER PRODUCT')
    const link = within(screen.getByRole('navigation', { name: 'Related products' })).getByRole('link', {
      name: new RegExp(`^Replaced by ${WEATHER_SITE_WARNING_PRODUCT.summary.headline}`),
    })
    expect(link).toHaveAttribute('href', `${BASE}tornado-warning-2`)
  })

  it('a cancelled product says CANCELLED and links to its cancel notice', async () => {
    mount('flash-flood-warning-2')
    await screen.findByTestId('weather-product-page')
    expect(standing()).toBe('cancelled')
    expect(screen.getByRole('link', { name: /^Cancelled by / })).toHaveAttribute(
      'href',
      `${BASE}flash-flood-warning-2-cancel`,
    )
  })

  it('a cancel product is a CANCELLATION NOTICE that links to what it cancels', async () => {
    mount('flash-flood-warning-2-cancel')
    await screen.findByTestId('weather-product-page')
    expect(standing()).toBe('notice')
    expect(screen.getByRole('link', { name: /^Cancels / })).toHaveAttribute(
      'href',
      `${BASE}flash-flood-warning-2`,
    )
  })

  it('a supersession permalink that is not a host-relative weather path fails the payload guard (error, never linked)', async () => {
    const item = product('tornado-warning-2')
    content['tornado-warning-2'] = {
      ...item,
      payload: { ...item.payload, supersedesPermalink: 'https://evil.example/weather/weather-desk/x' },
    }
    mount('tornado-warning-2')
    await screen.findByTestId('weather-error')
    expect(document.querySelector('a[href*="evil.example"]')).toBeNull()
  })

  it('shows visible update and correction revisions in scenario time with their notes, oldest first', async () => {
    mount('tornado-warning-2')
    const changes = await screen.findByTestId('weather-product-changes')
    const items = within(changes).getAllByRole('listitem')
    expect(items).toHaveLength(2)
    expect(items[0]).toHaveAttribute('data-revision-kind', 'update')
    expect(items[0]).toHaveTextContent('Updated the storm location and movement.')
    expect(items[1]).toHaveAttribute('data-revision-kind', 'correction')
    expect(items[1]).toHaveTextContent('Corrected the end time to 10:30 AM.')
    // 08:25 at -06:00 is 14:25Z: rendered in the exercise zone (Chicago, CST), not the browser's.
    expect(items[0]?.querySelector('time')).toHaveAttribute('datetime', '2026-12-02T08:25:00.0000000-06:00')
    expect(items[0]).toHaveTextContent(/8:25/)
  })

  it('a silent rewrite shows nothing: no revision, no chrome', async () => {
    mount('flood-watch-1')
    await screen.findByTestId('weather-product-page')
    expect(screen.queryByTestId('weather-product-changes')).toBeNull()
  })
})

describe('AC Watermark and imagery (NFR-008, D4-012)', () => {
  it('renders each image through ProductImagery with its alt text and the reserved EXERCISE slot', async () => {
    const item = product('tornado-warning-2')
    content['tornado-warning-2'] = {
      ...item,
      media: [mediaFixture({ id: 'm1', role: 'inline', alt: 'Radar image of the storm near Millbrook' })],
    }
    mount('tornado-warning-2')
    const imagery = await screen.findByTestId('weather-product-imagery')
    expect(within(imagery).getByAltText('Radar image of the storm near Millbrook')).toBeInTheDocument()
    expect(within(imagery).getByTestId('watermark-slot')).toBeInTheDocument()
  })

  it('a page with no imagery renders no imagery block but keeps the exercise frame', async () => {
    mount('flood-watch-1')
    await screen.findByTestId('weather-product-page')
    expect(screen.queryByTestId('weather-product-imagery')).toBeNull()
    expect(screen.getByTestId('weather-channel-frame')).toBeInTheDocument()
    expect(document.querySelectorAll('[data-skin-scope]')).toHaveLength(1)
  })
})

describe('AC Tombstone and not-found (XC-010, XC-001)', () => {
  const tombstone = (): ChannelContentTombstoneDto => mock('tornado-warning-0') as ChannelContentTombstoneDto

  it('a retracted product serves the withdrawn notice with its scenario time, in the skin, never the headline', async () => {
    mount('tornado-warning-0')
    const page = await screen.findByTestId('weather-product-tombstone')
    expect(screen.getByRole('heading', { level: 1, name: 'This product has been withdrawn' })).toBeInTheDocument()
    expect(page.querySelector('time')).toHaveAttribute('datetime', tombstone().retractedScenarioTime)
    expect(page).toHaveTextContent(/Withdrawn/)
    expect(screen.queryByTestId('weather-product-page')).toBeNull()
    expect(page.closest('[data-skin-scope]')).toHaveAttribute('data-skin-key', 'weather-desk')
    // No product chrome of any kind.
    expect(screen.queryByTestId('weather-severity-chip')).toBeNull()
    expect(screen.queryByTestId('weather-product-standing')).toBeNull()
    expect(page.querySelector('a')).toBeNull()
    expect(document.title).toContain('withdrawn')
  })

  it('a retracted forecast says forecast', async () => {
    content['forecast-north-am'] = { ...tombstone(), kind: 'forecast', slug: 'forecast-north-am',
      permalink: `${BASE}forecast-north-am` }
    mount('forecast-north-am')
    expect(await screen.findByRole('heading', { level: 1, name: 'This forecast has been withdrawn' }))
      .toBeInTheDocument()
  })

  it.each([
    ['unknown, draft, scheduled or another exercise (one bare 404)', 'not-found' as const],
  ])('%s renders the identical participant-world not-found, with no masthead', async (_name, answer) => {
    content.unknown = answer
    mount('unknown')
    const notFound = await screen.findByTestId('channel-not-found')
    expect(notFound.closest('[data-skin-scope]')).toBeNull()
    expect(screen.queryByTestId('weather-masthead')).toBeNull()
    expect(screen.queryByTestId('weather-channel-frame')).toBeNull()
    expect(document.title).toBe('Page not found')
  })

  it('an item that is not a weather product or forecast is the same not-found', async () => {
    content['tornado-warning-2'] = { ...product('tornado-warning-2'), kind: 'article', payload: {} }
    mount('tornado-warning-2')
    expect(await screen.findByTestId('channel-not-found')).toBeInTheDocument()
  })

  it('W-3: another permalink\'s tombstone is never this page\'s: the identical not-found', async () => {
    // The server answers flood-watch-1 with the tombstone of tornado-warning-0.
    content['flood-watch-1'] = mock('tornado-warning-0')
    mount('flood-watch-1')
    expect(await screen.findByTestId('channel-not-found')).toBeInTheDocument()
    expect(screen.queryByTestId('weather-product-tombstone')).toBeNull()
    expect(screen.queryByTestId('weather-masthead')).toBeNull()
  })

  it('a response for a different permalink is never rendered', async () => {
    content['flood-watch-1'] = product('tornado-warning-2')
    mount('flood-watch-1')
    expect(await screen.findByTestId('channel-not-found')).toBeInTheDocument()
    expect(screen.queryByTestId('weather-product-page')).toBeNull()
  })

  it('a weather product whose payload fails its guard is the error state, never rendered', async () => {
    const item = product('tornado-warning-2')
    content['tornado-warning-2'] = { ...item, payload: { ...item.payload, productType: 'tsunami' } }
    mount('tornado-warning-2')
    expect(await screen.findByTestId('weather-error')).toBeInTheDocument()
    expect(screen.queryByTestId('weather-product-page')).toBeNull()
  })

  it('a failed read shows the channel retry, and retrying recovers', async () => {
    content['flood-watch-1'] = 'error'
    mount('flood-watch-1')
    await screen.findByTestId('weather-error')
    content['flood-watch-1'] = mock('flood-watch-1')
    act(() => screen.getByRole('button', { name: 'Try again' }).click())
    await screen.findByTestId('weather-product-page')
  })
})

describe('Critical: a retracted product never shows (cache, in-flight read, live)', () => {
  it('returning after a retraction the page never heard shows pending, never the cached product', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const first = mount('tornado-warning-2', client)
    await screen.findByTestId('weather-product-page')
    first.unmount()

    // Retracted while the reader is elsewhere; the confirming read is held in flight.
    const gate = deferred<void>()
    const retracted = mock('tornado-warning-0') as ChannelContentTombstoneDto
    const original = vi.mocked(api.get).getMockImplementation() as Get
    vi.mocked(api.get).mockImplementation((async (url: string, config?: never) => {
      if (url === '/channels/weather/content/weather-desk/tornado-warning-2') {
        await gate.promise
        return {
          data: { ...retracted, slug: 'tornado-warning-2', permalink: `${BASE}tornado-warning-2` },
          status: 200,
        } as AxiosResponse
      }
      return original(url, config)
    }) as unknown as typeof api.get)

    mount('tornado-warning-2', client)
    await waitFor(() => expect(
      vi.mocked(api.get).mock.calls.filter(c => String(c[0]).includes('tornado-warning-2')).length,
    ).toBeGreaterThan(1))
    // The cached published item is NOT shown while the confirming read is in flight.
    expect(screen.queryByTestId('weather-product-page')).toBeNull()
    expect(screen.queryByText(WEATHER_SITE_WARNING_PRODUCT.summary.headline)).toBeNull()
    expect(screen.queryByTestId('weather-masthead')).toBeNull()
    gate.resolve()
    await screen.findByTestId('weather-product-tombstone')
    expect(screen.queryByText(WEATHER_SITE_WARNING_PRODUCT.summary.headline)).toBeNull()
  })

  it('a retraction heard on the stream swaps the page for the tombstone at once', async () => {
    const view = mount('tornado-warning-2')
    await screen.findByTestId('weather-product-page')
    const item = product('tornado-warning-2')
    // The server now says retracted too, so the follow-up revalidation agrees.
    content['tornado-warning-2'] = { ...(mock('tornado-warning-0') as object), slug: 'tornado-warning-2',
      permalink: `${BASE}tornado-warning-2` }
    act(() => {
      view.rig.connection.emit('ContentRetracted', retractedFrame({
        id: item.id, channelId: 'weather', permalink: item.permalink,
      }))
      view.rig.tick()
    })
    await screen.findByTestId('weather-product-tombstone')
    expect(screen.queryByTestId('weather-product-page')).toBeNull()
    expect(screen.queryByText(item.headline)).toBeNull()
    expect(screen.queryByTestId('weather-ibw-grid')).toBeNull()
  })
})

describe('Withdrawal announcement (live region that survives the swap)', () => {
  const region = () => screen.getByTestId('weather-withdrawn-region')

  it('a live retraction is announced once, in a polite status region', async () => {
    const view = mount('tornado-warning-2')
    await screen.findByTestId('weather-product-page')
    expect(region()).toHaveAttribute('role', 'status')
    expect(region()).toHaveTextContent('')
    const item = product('tornado-warning-2')
    content['tornado-warning-2'] = { ...(mock('tornado-warning-0') as object), slug: 'tornado-warning-2',
      permalink: `${BASE}tornado-warning-2` }
    const mutations: string[] = []
    const observer = new MutationObserver(() => mutations.push(region().textContent ?? ''))
    observer.observe(region(), { childList: true, characterData: true, subtree: true })
    act(() => {
      view.rig.connection.emit('ContentRetracted', retractedFrame({
        id: item.id, channelId: 'weather', permalink: item.permalink,
      }))
      view.rig.tick()
    })
    await screen.findByTestId('weather-product-tombstone')
    // The same element before and after the swap, written once.
    expect(region()).toHaveTextContent('This product has been withdrawn')
    await new Promise(resolve => setTimeout(resolve, 50)) // the revalidation read settles
    observer.disconnect()
    expect(mutations.filter(text => text !== '')).toHaveLength(1)
  })

  it('a page that first loads as a tombstone announces nothing', async () => {
    mount('tornado-warning-0')
    await screen.findByTestId('weather-product-tombstone')
    expect(region()).toHaveTextContent('')
  })
})

describe('Reads start together', () => {
  it('the permalink read and the zones read are both in flight before either resolves', async () => {
    const gate = deferred<void>()
    const original = vi.mocked(api.get).getMockImplementation() as Get
    const started: string[] = []
    vi.mocked(api.get).mockImplementation((async (url: string, config?: never) => {
      started.push(url)
      await gate.promise
      return original(url, config)
    }) as unknown as typeof api.get)
    mount('tornado-warning-2')
    await waitFor(() => expect(started).toHaveLength(2))
    expect(started.sort()).toEqual([
      '/channels/weather/content/weather-desk/tornado-warning-2',
      '/weather/zones',
    ])
    gate.resolve()
    await screen.findByTestId('weather-product-page')
  })
})

describe('Critical: a cancelled or superseded product is never shown as in effect', () => {
  /** Holds every site read until `gate.resolve()`; counts the reads that arrived. */
  function holdSiteReads() {
    const gate = deferred<void>()
    let reads = 0
    const original = vi.mocked(api.get).getMockImplementation() as Get
    vi.mocked(api.get).mockImplementation((async (url: string, config?: never) => {
      if (url === '/weather/site') {
        reads += 1
        await gate.promise
      }
      return original(url, config)
    }) as unknown as typeof api.get)
    return { gate, siteReads: () => reads }
  }

  function cancelledSite(): WeatherSiteDto {
    const next = structuredClone(WEATHER_SITE_FIXTURE)
    const rows: WeatherSiteProductDto[] = next.products.map(row => row.summary.slug === 'flood-watch-1'
      ? {
        ...row,
        state: 'cancelled' as const,
        supersededBy: { permalink: `${BASE}flash-flood-warning-2-cancel`, action: 'cancel' as const },
      }
      : row)
    return { ...next, products: rows }
  }

  it('waits for the status read: an active-looking product is never painted before it lands', async () => {
    const { gate, siteReads } = holdSiteReads()
    mount('flood-watch-1')
    await waitFor(() => expect(siteReads()).toBe(1))
    expect(screen.queryByTestId('weather-product-page')).toBeNull()
    gate.resolve()
    await screen.findByTestId('weather-product-page')
    expect(standing()).toBe('active')
  })

  it('a cancel published while the reader was away is shown as CANCELLED, never from the cached site', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const first = mount('flood-watch-1', client)
    await screen.findByTestId('weather-product-page')
    expect(standing()).toBe('active')
    first.unmount()

    site[NORTH] = cancelledSite()
    const { gate, siteReads } = holdSiteReads()
    mount('flood-watch-1', client)
    await waitFor(() => expect(siteReads()).toBe(1))
    // The cached product and cached site are both unconfirmed: nothing paints "in effect".
    expect(screen.queryByTestId('weather-product-standing')).toBeNull()
    gate.resolve()
    await screen.findByTestId('weather-product-standing')
    expect(standing()).toBe('cancelled')
    expect(screen.queryByText('IN EFFECT')).toBeNull()
  })

  it('a cancel published while the page is open flips the banner and is announced once', async () => {
    const view = mount('flood-watch-1')
    await screen.findByTestId('weather-product-page')
    expect(standing()).toBe('active')
    expect(screen.getByTestId('weather-product-standing-region')).toHaveTextContent('')
    site[NORTH] = cancelledSite()
    act(() => {
      view.rig.connection.emit('ContentPublished', {
        id: 'x', channelId: 'weather', kind: 'weather_product', outlet: WEATHER_SITE_FIXTURE.products[0]?.summary.outlet,
        slug: 'flash-flood-warning-2-cancel', permalink: `${BASE}flash-flood-warning-2-cancel`, state: 'published',
        headline: 'cancel', dek: null, kicker: null, category: null, hero: null,
        publishedScenarioTime: '2026-12-02T14:41:00Z', updatedScenarioTime: null, featured: false, payload: {},
      })
      view.rig.tick()
    })
    await waitFor(() => expect(standing()).toBe('cancelled'))
    expect(screen.getByTestId('weather-product-standing-region')).toHaveTextContent('CANCELLED')
    expect(screen.getByRole('link', { name: /^Cancelled by / })).toBeInTheDocument()
  })

  it.each([
    ['the status read fails', 'error' as const, true],
    ['the only zone is unknown (a bare 404)', 'not-found' as const, false],
  ])('%s: STATUS NOT CONFIRMED, never IN EFFECT; links only a zone that did not 404 (%#)',
    async (_name, answer, linked) => {
      site[NORTH] = answer
      mount('flood-watch-1')
      await screen.findByTestId('weather-product-page')
      expect(standing()).toBe('unconfirmed')
      expect(screen.getByTestId('weather-product-standing')).toHaveTextContent('STATUS NOT CONFIRMED')
      expect(screen.queryByText('IN EFFECT')).toBeNull()
      const link = screen.queryByRole('link', { name: /current alerts/i })
      if (linked) expect(link).toHaveAttribute('href', `/weather/zones/${NORTH}`)
      else expect(link).toBeNull()
    })

  it('S-2: a zone that answers 404 is skipped for the next of the product zones', async () => {
    zonesAnswer = 'error' // so the page cannot pre-filter the product zones
    const item = product('flood-watch-1')
    content['flood-watch-1'] = {
      ...item,
      payload: { ...item.payload, zoneSlugs: ['deleted-zone', NORTH] },
    }
    mount('flood-watch-1')
    await screen.findByTestId('weather-product-page')
    expect(standing()).toBe('active')
    expect(calls.filter(url => url === '/weather/site')).toHaveLength(2)
  })

  it('S-2: when every zone answers 404 there is no alerts link to a missing zone', async () => {
    zonesAnswer = 'error'
    const item = product('flood-watch-1')
    content['flood-watch-1'] = {
      ...item,
      payload: { ...item.payload, zoneSlugs: ['deleted-zone', 'other-gone-zone'] },
    }
    mount('flood-watch-1')
    await screen.findByTestId('weather-product-page')
    expect(standing()).toBe('unconfirmed')
    expect(screen.queryByRole('link', { name: /current alerts/i })).toBeNull()
  })

  it('W-1: a confirmed read that does not list the product is calm, never "in effect"', async () => {
    const next = structuredClone(WEATHER_SITE_FIXTURE)
    site[NORTH] = { ...next, products: next.products.filter(row => row.summary.slug !== 'flood-watch-1') }
    mount('flood-watch-1')
    await screen.findByTestId('weather-product-page')
    expect(standing()).toBe('not-current')
    const banner = screen.getByTestId('weather-product-standing')
    expect(banner).toHaveTextContent('NOT AMONG THE CURRENT ALERTS')
    expect(banner).not.toHaveTextContent(/NOT CONFIRMED|IN EFFECT/)
    expect(within(banner).getByRole('link', { name: /current alerts/i }))
      .toHaveAttribute('href', `/weather/zones/${NORTH}`)
  })

  it('W-1: a product published after scenario now (a backward jump) is not-current too', async () => {
    const item = product('flood-watch-1')
    content['flood-watch-1'] = { ...item, publishedScenarioTime: '2026-12-02T18:00:00Z' }
    const next = structuredClone(WEATHER_SITE_FIXTURE)
    site[NORTH] = { ...next, products: next.products.filter(row => row.summary.slug !== 'flood-watch-1') }
    mount('flood-watch-1')
    await screen.findByTestId('weather-product-page')
    expect(standing()).toBe('not-current')
  })

  it.each([
    ['an ended window still reads EXPIRED', 'high-wind-advisory-0', 'expired'],
    ['a cancel product is a CANCELLATION NOTICE', 'flash-flood-warning-2-cancel', 'notice'],
  ])('without a site read %s', async (_name, slug, expected) => {
    site[NORTH] = 'error'
    mount(slug)
    await screen.findByTestId('weather-product-page')
    expect(standing()).toBe(expected)
  })

  it('W-1: with a confirmed read but no row, an ended window and a cancel keep their words', async () => {
    site[NORTH] = { ...structuredClone(WEATHER_SITE_FIXTURE), products: [] }
    mount('high-wind-advisory-0')
    await screen.findByTestId('weather-product-page')
    expect(standing()).toBe('expired')
  })

  it('W-2: a scenario-clock change revalidates the site read (second GET)', async () => {
    const listeners = new Set<() => void>()
    setExerciseClock({
      scenarioNow: () => new Date(Date.parse('2026-12-02T14:40:00Z')),
      subscribe: fn => {
        listeners.add(fn)
        return () => {
          listeners.delete(fn)
        }
      },
    })
    mount('flood-watch-1')
    await screen.findByTestId('weather-product-page')
    await waitFor(() => expect(listeners.size).toBeGreaterThan(0))
    const base = calls.filter(url => url === '/weather/site').length
    await new Promise(resolve => setTimeout(resolve, 2100)) // clear the burst window
    act(() => {
      for (const notify of [...listeners]) notify()
    })
    await waitFor(() => expect(calls.filter(url => url === '/weather/site').length).toBeGreaterThan(base))
  }, 10_000)
})

describe('CR-001: window states never come from the wall clock (COR-053)', () => {
  it('keeps the server state when the exercise clock mirrors wall time, whatever the date', async () => {
    resetExerciseClock()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.parse('2026-12-15T12:00:00Z')) // long after every fixture expiry
    mount('flood-watch-1')
    await vi.waitFor(() => expect(screen.getByTestId('weather-product-page')).toBeInTheDocument())
    expect(standing()).toBe('active')
  })

  it('does not turn a product PENDING when the wall date is before the scenario', async () => {
    resetExerciseClock()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.parse('2020-01-01T00:00:00Z'))
    mount('flood-watch-1')
    await vi.waitFor(() => expect(screen.getByTestId('weather-product-page')).toBeInTheDocument())
    expect(standing()).toBe('active')
  })

  it('keeps the server state when the server knows no scenario time', async () => {
    site[NORTH] = structuredClone(
      { ...WEATHER_SITE_FIXTURE, nowScenarioTime: null, products: WEATHER_SITE_FIXTURE.products
        .map(row => ({ ...row, state: row.state === 'cancelled' ? row.state : 'active' as const })) },
    )
    pinScenarioClock('2030-01-01T00:00:00Z') // a "real" clock far past every expiry
    mount('high-wind-advisory-0')
    await screen.findByTestId('weather-product-page')
    expect(standing()).toBe('active')
  })

  it('under a real scenario clock a pending product shows a countdown, then flips on the tick', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    pinScenarioClock('2026-12-02T14:40:00Z')
    mount('wind-advisory-1')
    await vi.waitFor(() => expect(screen.getByTestId('weather-product-page')).toBeInTheDocument())
    expect(standing()).toBe('pending')
    expect(screen.getByTestId('weather-product-standing')).toHaveTextContent(/EFFECTIVE IN 1 HR 20 MIN/)
    pinScenarioClock('2026-12-02T16:05:00Z') // past the 16:00Z effective instant
    act(() => {
      vi.advanceTimersByTime(31_000)
    })
    expect(standing()).toBe('active')
    expect(screen.getByTestId('weather-product-standing-region')).toHaveTextContent('IN EFFECT')
  })

  it('a scenario clock past the expiry reads EXPIRED with no refetch', async () => {
    pinScenarioClock('2026-12-02T15:45:00Z') // tornado-warning-2 expires 15:30Z
    mount('tornado-warning-2')
    await screen.findByTestId('weather-product-page')
    expect(standing()).toBe('expired')
    expect(calls.filter(url => url === '/weather/site')).toHaveLength(1)
  })
})

describe('After a stream gap: the product page on the recovery path', () => {
  const reconnect = (rig: Rig) => act(async () => {
    rig.connection.setState(HubConnectionState.Reconnecting)
    rig.connection.setState(HubConnectionState.Connected)
  })

  it('a re-read of a withheld status never swaps the article for the pending shell', async () => {
    const { rig } = mount('tornado-warning-2')
    await screen.findByTestId('weather-product-page')
    site[NORTH] = 'error'
    await reconnect(rig)
    await waitFor(() => expect(standing()).toBe('unconfirmed'))
    // The next read is held: a clock or frame revalidation in flight.
    const held = deferred<AxiosResponse>()
    const original = vi.mocked(api.get).getMockImplementation() as Get
    vi.mocked(api.get).mockImplementation(((url: string, config?: never) =>
      url === '/weather/site' ? held.promise : original(url, config)) as typeof api.get)
    act(() => { void rig.client.invalidateQueries({ predicate: q => q.queryKey.includes(NORTH) }) })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(rig.client.isFetching()).toBeGreaterThan(0)
    expect(screen.getByTestId('weather-product-page')).toBeInTheDocument()
    expect(standing()).toBe('unconfirmed')
  })

  it('product -> error -> loading -> tombstone still announces the withdrawal', async () => {
    const { rig } = mount('tornado-warning-2')
    await screen.findByTestId('weather-product-page')
    const item = product('tornado-warning-2')
    content['tornado-warning-2'] = 'error'
    await reconnect(rig)
    const retry = await screen.findByRole('button', { name: /try again/i })
    content['tornado-warning-2'] = {
      id: item.id,
      channelId: 'weather',
      kind: 'weather_product',
      outlet: item.outlet,
      slug: item.slug,
      permalink: item.permalink,
      state: 'retracted',
      retractedScenarioTime: '2026-12-02T14:30:00Z',
    }
    act(() => retry.click())
    await screen.findByTestId('weather-product-tombstone')
    expect(screen.getByTestId('weather-withdrawn-region'))
      .toHaveTextContent('This product has been withdrawn')
  })
})
