/**
 * Weather story 09 (#760): accessibility (NFR-001) and page-view telemetry (F15, XC-004, WX-022).
 * axe reports no serious / critical violation at a 320 px and a 1280 px container for the product,
 * forecast and tombstone pages (jsdom does no layout, so contrast and reflow are pinned from the
 * stylesheets instead), landmarks and heading order are right, severity and state are never
 * colour-only, and each page emits exactly one `article_view` (real content id, `payload.kind`,
 * `productType` for a product) per session and item, plus a best-effort `content_dwell`.
 */
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { useOptionalSession } from '@/core/auth/session'
import { useOptionalExerciseContext } from '@/core/exerciseContext'
import { getEmittedTelemetryEvents, resetTelemetryBuffer } from '@/core/telemetry'
import type { ChannelContentTombstoneDto } from '@/features/channels/contract'
import { resetContentViewTelemetry } from '@/features/channels/data/useContentViewTelemetry'
import {
  mediaFixture,
  pinScenarioClock,
  resetExerciseClock,
  seriousAxeViolations,
} from '@/features/channels/primitives/primitivesTestUtils'
import {
  WEATHER_SITE_FIXTURE,
  WEATHER_ZONE_FIXTURES,
  type ForecastDto,
  type WeatherProductDto,
} from '@/features/weather/contract'
import { WEATHER_MOCK_PERMALINK_CONTENT } from '@/features/weather/mocks'
import { readSrcFile } from '@/test/readSource'
import { ForecastPermalinkPage } from './ForecastPermalinkPage'
import { ProductPage } from './ProductPage'
import { ProductTombstone } from './ProductTombstone'

vi.mock('@/core/auth/session', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/auth/session')>()
  return { ...actual, useOptionalSession: vi.fn() }
})
vi.mock('@/core/exerciseContext', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/exerciseContext')>()
  return {
    ...actual,
    useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'America/Chicago' }),
    useOptionalExerciseContext: vi.fn(),
  }
})
vi.mock('@/features/participant-shell/components/OverlayLayer', () => ({
  useOverlayState: () => ({ state: 'none' }),
}))

const find = (slug: string) => {
  const item = WEATHER_MOCK_PERMALINK_CONTENT.find(candidate => candidate.slug === slug)
  if (item === undefined) throw new Error(`no mock ${slug}`)
  return structuredClone(item)
}
const WARNING = find('tornado-warning-2') as WeatherProductDto
const FORECAST = find('forecast-north-am') as ForecastDto
const TOMBSTONE = find('tornado-warning-0') as ChannelContentTombstoneDto

let now = 1000
const events = (type: string) => getEmittedTelemetryEvents().filter(e => e.eventType === type)

beforeEach(() => {
  now = 1000
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  pinScenarioClock('2026-12-02T14:40:00Z')
  ;(useOptionalSession as Mock).mockReturnValue({ accountId: 'acct-1', isReadOnly: false })
  ;(useOptionalExerciseContext as Mock).mockReturnValue({ exerciseId: 'ex-1', timeZone: 'America/Chicago' })
  resetTelemetryBuffer()
  resetContentViewTelemetry()
})
afterEach(() => {
  vi.restoreAllMocks()
  resetExerciseClock()
})

function product(item: WeatherProductDto = WARNING, width = '1280px') {
  const row = WEATHER_SITE_FIXTURE.products.find(c => c.summary.id === item.id) ?? null
  return (
    <MemoryRouter>
      <main style={{ width }}>
        <ProductPage
          product={item}
          zones={WEATHER_ZONE_FIXTURES}
          site={row === null ? null : WEATHER_SITE_FIXTURE}
          statusZoneSlug="kestrel-county-north"
        />
      </main>
    </MemoryRouter>
  )
}

const forecast = (width = '1280px') => (
  <MemoryRouter>
    <main style={{ width }}>
      <ForecastPermalinkPage forecast={FORECAST} zones={WEATHER_ZONE_FIXTURES} />
    </main>
  </MemoryRouter>
)

const withImagery = (): WeatherProductDto => ({
  ...WARNING,
  media: [mediaFixture({ id: 'm1', role: 'inline', alt: 'Radar image of the storm near Millbrook' })],
})

describe('AC Accessibility and look (NFR-001, #680)', () => {
  it.each([['320px'], ['1280px']])('product page has no serious axe violation at %s', async width => {
    const { container } = render(product(withImagery(), width))
    expect(await seriousAxeViolations(container)).toEqual([])
  })

  it.each([['320px'], ['1280px']])('forecast page has no serious axe violation at %s', async width => {
    const { container } = render(forecast(width))
    expect(await seriousAxeViolations(container)).toEqual([])
  })

  it('tombstone page has no serious axe violation and one h1', async () => {
    const { container } = render(
      <MemoryRouter><main><ProductTombstone tombstone={TOMBSTONE} /></main></MemoryRouter>,
    )
    expect(await seriousAxeViolations(container)).toEqual([])
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
  })

  it.each([
    ['product', () => product(withImagery())],
    ['forecast', () => forecast()],
  ])('%s: one h1 first, then h2 sections, no skipped level, named regions', (_name, build) => {
    render(build())
    const levels = screen.getAllByRole('heading').map(h => Number(h.tagName.slice(1)))
    expect(levels.filter(level => level === 1)).toHaveLength(1)
    expect(levels[0]).toBe(1)
    for (let i = 1; i < levels.length; i += 1) {
      expect((levels[i] as number) - (levels[i - 1] as number)).toBeLessThanOrEqual(1)
    }
    for (const region of screen.getAllByRole('region')) expect(region).toHaveAccessibleName()
  })

  it('never carries severity or state by colour alone: words and a decorative icon', () => {
    render(product())
    const chip = screen.getByTestId('weather-severity-chip')
    expect(chip.textContent).toMatch(/WARNING/)
    expect(chip.querySelector('svg')).not.toBeNull()
    const banner = screen.getByTestId('weather-product-standing')
    expect(banner.textContent).toMatch(/IN EFFECT/)
    expect(banner.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
  })

  it('the monospace product text wraps at 320 px: pre-wrap + anywhere, no fixed width or sideways scroll', () => {
    const text = readSrcFile('features/weather/components/product/ProductText.module.css')
    expect(text).toMatch(/white-space:\s*pre-wrap/)
    expect(text).toMatch(/overflow-wrap:\s*anywhere/)
    const page = readSrcFile('features/weather/pages/productPage.module.css')
    expect(page).toMatch(/overflow-wrap:\s*anywhere/)
    expect(page).not.toMatch(/overflow-x:\s*(auto|scroll)/)
    expect(page).not.toMatch(/(?<!min-|max-)width:\s*\d{3,}px/)
  })

  it('names no wall-clock read and no COBRA or MUI import in the page files', () => {
    for (const file of ['ProductPage.tsx', 'ProductPageContainer.tsx', 'ForecastPermalinkPage.tsx',
      'ProductTombstone.tsx', 'ProductStanding.tsx', 'productPageModel.ts']) {
      const source = readSrcFile(`features/weather/pages/${file}`)
        .replace(/\/\*[\s\S]*?\*\//g, '')
      expect(source, file).not.toMatch(/@mui\/|@\/theme|Date\.now|new Date\(|toLocale/)
    }
  })
})

describe('AC Telemetry (XC-004, WX-022): one article_view per session and item', () => {
  it('a product emits article_view keyed by its content id with kind and productType', () => {
    const view = render(product())
    expect(events('article_view')).toHaveLength(1)
    const [event] = events('article_view')
    expect(event?.target).toEqual({ entityType: 'content_item', entityId: WARNING.id })
    expect(event?.channel).toBe('weather')
    expect(event?.payload).toMatchObject({ kind: 'weather_product', productType: 'warning' })
    // A re-render, a StrictMode-style remount and a re-open emit nothing more.
    view.rerender(product())
    view.unmount()
    render(product())
    expect(events('article_view')).toHaveLength(1)
  })

  it('a forecast emits article_view with kind forecast and no productType', () => {
    render(forecast())
    const [event] = events('article_view')
    expect(event?.target).toEqual({ entityType: 'content_item', entityId: FORECAST.id })
    expect(event?.payload).toMatchObject({ kind: 'forecast' })
    expect(event?.payload).not.toHaveProperty('productType')
  })

  it('sends one best-effort content_dwell at unmount, and nothing for server-side issuance events', () => {
    const view = render(product())
    now += 12_000
    view.unmount()
    expect(events('content_dwell')).toHaveLength(1)
    expect(events('content_dwell')[0]?.payload).toMatchObject({ seconds: 12, kind: 'weather_product' })
    const types = new Set(getEmittedTelemetryEvents().map(e => e.eventType))
    expect([...types].sort()).toEqual(['article_view', 'content_dwell'])
  })

  it('the tombstone is never a view', () => {
    render(<MemoryRouter><ProductTombstone tombstone={TOMBSTONE} /></MemoryRouter>)
    expect(getEmittedTelemetryEvents()).toEqual([])
  })

  it('a read-only (shared) session is session-level, with no participant id', () => {
    ;(useOptionalSession as Mock).mockReturnValue({ accountId: 'shared-1', isReadOnly: true })
    render(product())
    const [event] = events('article_view')
    expect(event?.payload).toMatchObject({ sessionLevel: true })
    expect(JSON.stringify(event?.actor)).not.toContain('participantId')
  })
})
