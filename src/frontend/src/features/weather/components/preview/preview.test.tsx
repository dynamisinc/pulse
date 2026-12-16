/**
 * Weather story 11, AC "Live participant preview": the participant-world preview bodies render
 * the real story 07 / 08 components from a draft projection inside the Weather Desk skin scope,
 * show the NWS furniture, leave unset times out, and take nothing staff-only.
 */
import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import '@/features/weather/skin'
import {
  WEATHER_FORECAST_FIXTURES,
  WEATHER_WARNING_FIXTURE,
  type WeatherProductProjection,
} from '@/features/weather/contract'
import { pinScenarioClock, resetExerciseClock } from '@/features/channels/primitives/primitivesTestUtils'
import { ForecastPreview } from './ForecastPreview'
import { ProductPreview } from './ProductPreview'

vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'America/Chicago' }),
}))
vi.mock('@/features/participant-shell/components/OverlayLayer', () => ({
  useOverlayState: () => ({ state: 'none' }),
}))

const outlet = { slug: 'weather-desk', skinKey: 'weather-desk', skinOverrides: null } as const

beforeEach(() => {
  resetExerciseClock()
  pinScenarioClock('2026-12-02T14:00:00Z')
})

const projection: WeatherProductProjection = WEATHER_WARNING_FIXTURE.payload

describe('ProductPreview', () => {
  it('renders chip, headline verbatim, times, IBW and the NWS product text', () => {
    render(
      <ProductPreview
        outlet={outlet}
        headline="Tornado WARNING <b>x</b>"
        narrative="Take cover."
        projection={projection}
        hero={null}
      />,
    )
    expect(screen.getByTestId('weather-severity-chip')).toHaveTextContent('WARNING')
    expect(screen.getByTestId('weather-preview-headline').textContent).toBe('Tornado WARNING <b>x</b>')
    expect(screen.getByTestId('weather-product-times')).toBeInTheDocument()
    expect(screen.getByTestId('weather-ibw-grid')).toBeInTheDocument()
    const text = screen.getByTestId('weather-product-text').textContent ?? ''
    expect(text).toContain('...Tornado WARNING <b>x</b>...')
    expect(text).toContain('&&')
    expect(text).toContain('$$')
  })

  it('leaves the times out until both are valid, and shows a hint for no projection', () => {
    const { rerender } = render(
      <ProductPreview
        outlet={outlet}
        headline=""
        narrative=""
        projection={{ ...projection, effectiveScenarioTime: '', ibw: null }}
        hero={null}
      />,
    )
    expect(screen.queryByTestId('weather-product-times')).not.toBeInTheDocument()
    expect(screen.getByText('Set effective and expires to see the times.')).toBeInTheDocument()
    expect(screen.getByText('The headline appears here.')).toBeInTheDocument()
    rerender(<ProductPreview outlet={outlet} headline="" narrative="" projection={null} hero={null} />)
    expect(screen.getByTestId('weather-preview-incomplete')).toBeInTheDocument()
  })

  it('mounts the outlet skin scope on its own subtree', () => {
    const { container } = render(
      <ProductPreview outlet={outlet} headline="H" narrative="" projection={projection} hero={null} />,
    )
    expect(container.querySelector('[data-skin-key="weather-desk"], [data-skin-scope]')).not.toBeNull()
  })
})

describe('ForecastPreview', () => {
  const payload = WEATHER_FORECAST_FIXTURES[0]?.payload
  it('renders conditions and periods that satisfy the contract, without a router around it', () => {
    render(
      <ForecastPreview
        outlet={outlet}
        zoneName="Kestrel North"
        payload={{ ...payload }}
        issuedScenarioTime="2026-12-02T14:00:00Z"
      />,
    )
    expect(screen.getByTestId('weather-current-conditions')).toBeInTheDocument()
    expect(screen.getAllByTestId('weather-forecast-period').length).toBe(payload?.periods.length)
  })

  it('draws only valid parts: a broken period is left out, not half-rendered', () => {
    render(
      <ForecastPreview
        outlet={outlet}
        zoneName="Z"
        payload={{ current: { tempF: 'x' }, periods: [{ label: 'Tonight' }] }}
        issuedScenarioTime="2026-12-02T14:00:00Z"
      />,
    )
    expect(screen.getByTestId('weather-preview-no-conditions')).toBeInTheDocument()
    expect(screen.getByTestId('weather-preview-no-periods')).toBeInTheDocument()
  })
})
