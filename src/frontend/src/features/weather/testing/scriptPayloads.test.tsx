/**
 * features/weather/testing/scriptPayloads.test.tsx
 * ---------------------------------------------------------------------------
 * NFR-004 on the RENDERED page (weather-source story 14, #765): `<script>` and `<img onerror>`
 * text in a product's headline, narrative and IBW, and in a forecast's headline and discussion,
 * shows as literal text and creates no element. The product carries one legitimate image (a
 * distinct fixture URL), so an injected `img` cannot hide behind it.
 */
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import { mediaFixture } from '@/features/channels/primitives/primitivesTestUtils'
import {
  WEATHER_FORECAST_FIXTURE,
  WEATHER_UPGRADE_FIXTURE,
  WEATHER_ZONE_FIXTURES,
  type ForecastDto,
  type WeatherProductDto,
} from '../contract'
import { ForecastPermalinkPage } from '../pages/ForecastPermalinkPage'
import { ProductPage } from '../pages/ProductPage'

vi.mock('@/core/exerciseContext', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/exerciseContext')>()
  return {
    ...actual,
    useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'America/Chicago' }),
  }
})
vi.mock('@/features/participant-shell/components/OverlayLayer', () => ({
  useOverlayState: () => ({ state: 'none' }),
}))

const payloadFor = (field: string): string =>
  `${field} <script>window.__wx=1</script><img src=x onerror="window.__wx=2">`

const REAL_IMAGE = '/mock-media/radar-legit.png'

const PRODUCT: WeatherProductDto = {
  ...WEATHER_UPGRADE_FIXTURE,
  headline: payloadFor('headline'),
  bodyHtml: payloadFor('narrative'),
  media: [mediaFixture({ id: 'radar', url: REAL_IMAGE, alt: 'Radar image' })],
  payload: {
    ...WEATHER_UPGRADE_FIXTURE.payload,
    ibw: {
      what: payloadFor('what'),
      where: payloadFor('where'),
      when: payloadFor('when'),
      impacts: payloadFor('impacts'),
    },
  },
}

const FORECAST: ForecastDto = {
  ...WEATHER_FORECAST_FIXTURE,
  headline: payloadFor('forecast-headline'),
  payload: { ...WEATHER_FORECAST_FIXTURE.payload, discussion: payloadFor('discussion') },
}

function expectInert(container: HTMLElement, fields: readonly string[], images: readonly string[]) {
  for (const field of fields) expect(container.textContent).toContain(payloadFor(field))
  expect(container.querySelector('script')).toBeNull()
  expect([...container.querySelectorAll('img')].map(img => img.getAttribute('src'))).toEqual(images)
  expect(container.querySelector('[onerror]')).toBeNull()
}

describe('NFR-004: script payloads on the rendered weather pages', () => {
  it('product page: headline, narrative and IBW are literal text', () => {
    const { container } = render(
      <MemoryRouter>
        <ProductPage product={PRODUCT} zones={WEATHER_ZONE_FIXTURES} site={null} />
      </MemoryRouter>,
    )
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(payloadFor('headline'))
    expectInert(container, ['headline', 'narrative', 'what', 'where', 'when', 'impacts'],
      [REAL_IMAGE])
  })

  it('forecast page: headline and discussion are literal text, with no img at all', () => {
    const { container } = render(
      <MemoryRouter>
        <ForecastPermalinkPage forecast={FORECAST} zones={WEATHER_ZONE_FIXTURES} />
      </MemoryRouter>,
    )
    expect(screen.getByRole('heading', { level: 1 }).textContent)
      .toBe(payloadFor('forecast-headline'))
    expectInert(container, ['forecast-headline', 'discussion'], [])
  })
})
