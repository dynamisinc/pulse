/**
 * features/weather/testing/textOnlyWarningMark.test.tsx
 * ---------------------------------------------------------------------------
 * NFR-008 on a warning page with no imagery (weather-source story 14, #765): `ProductPage`
 * reserves the EXERCISE slot itself, so the page carries the mark with the banners off. Warnings
 * only (NFR-008 names weather warning products); a warning with imagery is marked on the image.
 */
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mediaFixture } from '@/features/channels/primitives/primitivesTestUtils'
import type { ChromeConfig } from '@/features/participant-shell/mountContract'
import { readSrcFile } from '@/test/readSource'
import {
  WEATHER_UPGRADE_FIXTURE,
  WEATHER_WATCH_FIXTURE,
  WEATHER_ZONE_FIXTURES,
  type WeatherProductDto,
} from '../contract'
import { ProductPage } from '../pages/ProductPage'

const ctl = vi.hoisted(() => ({ enabled: true, watermark: true }))

vi.mock('@/features/participant-shell/chromeConfig', async importOriginal => {
  const actual = await importOriginal<typeof import('@/features/participant-shell/chromeConfig')>()
  const banner = { text: 'BANNER', fg: '#fff', bg: '#000' }
  return {
    ...actual,
    useChromeConfigAvailable: () => true,
    useChromeConfig: (): ChromeConfig => ({
      enabled: ctl.enabled,
      watermark: ctl.watermark,
      top: banner,
      bottom: banner,
    }),
  }
})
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

beforeEach(() => {
  ctl.enabled = true
  ctl.watermark = true
})

const page = (product: WeatherProductDto) => render(
  <MemoryRouter>
    <ProductPage product={product} zones={WEATHER_ZONE_FIXTURES} site={null} />
  </MemoryRouter>,
)

describe('ProductPage: EXERCISE mark on a text-only warning', () => {
  it.each([
    ['banners off, watermark on', false, true, 'true'],
    ['banners on, watermark on', true, true, 'true'],
    ['banners off, watermark off (never both off)', false, false, 'true'],
    ['banners on, watermark off', true, false, 'false'],
  ])('%s', (_name, enabled, watermark, shown) => {
    ctl.enabled = enabled
    ctl.watermark = watermark
    page(WEATHER_UPGRADE_FIXTURE)
    const slot = screen.getByTestId('watermark-slot')
    expect(slot).toHaveTextContent('EXERCISE')
    expect(slot).toHaveAttribute('data-watermark-shown', shown)
    // In the header, directly under the headline, so a cropped screenshot keeps the mark.
    const mark = screen.getByTestId('weather-product-mark')
    expect(mark.closest('header')).not.toBeNull()
    expect(mark.previousElementSibling).toBe(screen.getByRole('heading', { level: 1 }))
    expect(mark).toContainElement(slot)
    expect(slot).toHaveAttribute('aria-hidden', 'true')
    // The chip is absolute: it needs its own positioned row, or it lands on the product's words.
    expect(mark.className).toMatch(/mark/)
    const css = readSrcFile('features/weather/pages/productPage.module.css')
    expect(css).toMatch(/\.mark \{\s*position: relative;\s*min-height:/)
  })

  it('a warning with imagery has exactly one slot, the image\'s own', () => {
    page({ ...WEATHER_UPGRADE_FIXTURE, media: [mediaFixture({ id: 'radar' })] })
    expect(screen.getAllByTestId('watermark-slot')).toHaveLength(1)
    expect(screen.queryByTestId('weather-product-mark')).toBeNull()
  })

  it('a text-only watch adds no slot (warning products only)', () => {
    page(WEATHER_WATCH_FIXTURE)
    expect(screen.queryByTestId('watermark-slot')).toBeNull()
  })
})
