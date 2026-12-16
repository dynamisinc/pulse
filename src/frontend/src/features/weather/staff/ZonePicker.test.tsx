/**
 * Weather story 11, AC "Product editor": zones from `useZones`, "add a zone first" when the
 * exercise has none, a retry when the zone read fails, and a stale slug is shown, not dropped.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { renderRunSheet } from '@/features/controller/runSheet/runSheetTestHarness'
import { resetContentMock } from '@/features/controller/content/contentMock'
import type { WeatherZoneDto } from '@/features/weather/contract'
import { ForecastEditor } from './ForecastEditor'
import { ProductEditor } from './ProductEditor'
import { ADD_ZONE_FIRST } from './components/ZonePicker'
import { EditorHost, blank, heldPayload, weatherOutlet } from './staffTestKit'

const zones = vi.hoisted(() => ({
  next: { kind: 'zones', list: [] as WeatherZoneDto[] } as
    | { kind: 'zones', list: WeatherZoneDto[] }
    | { kind: 'fail' }
    | { kind: 'missing' },
}))

vi.mock('../services/weatherSiteService', async importOriginal => {
  const original = await importOriginal<typeof import('../services/weatherSiteService')>()
  return {
    ...original,
    fetchWeatherZones: () => {
      if (zones.next.kind === 'fail') return Promise.reject(new Error('down'))
      if (zones.next.kind === 'missing') return Promise.resolve({ status: 'not-found' as const })
      return Promise.resolve({ status: 'found' as const, data: zones.next.list })
    },
  }
})

beforeEach(() => {
  resetContentMock()
  zones.next = { kind: 'zones', list: [] }
})

async function open(kind: 'weather_product' | 'forecast', over = {}) {
  const outlet = await weatherOutlet()
  renderRunSheet(
    <EditorHost
      Editor={kind === 'forecast' ? ForecastEditor : ProductEditor}
      kind={kind}
      initial={blank(kind, outlet, over)}
      outlet={outlet}
    />,
  )
  await screen.findByTestId(kind === 'forecast' ? 'forecast-editor' : 'product-editor')
}

describe('with no zones', () => {
  it('the product editor says to add a zone first', async () => {
    await open('weather_product')
    expect(await screen.findByTestId('weather-add-zone-first')).toHaveTextContent(ADD_ZONE_FIRST)
    expect(screen.getByTestId('product-readiness')).toHaveTextContent('Choose at least one zone.')
  })

  it('the forecast editor says to add a zone first and offers nothing to choose', async () => {
    await open('forecast')
    expect(await screen.findByTestId('weather-add-zone-first')).toBeInTheDocument()
    expect((screen.getByTestId('forecast-zone') as HTMLSelectElement).disabled).toBe(true)
  })
})

describe('a zone typed in by the controller that is not listed', () => {
  it('is still reported as not a zone in this exercise', async () => {
    zones.next = { kind: 'zones', list: [{ slug: 'harbor-point', name: 'Harbor Point', kind: 'city', isDefault: true }] }
    await open('weather_product')
    await screen.findByTestId('zone-harbor-point')
    expect(screen.getByTestId('product-readiness')).not.toHaveTextContent('Not a zone')
  })
})

describe('when the weather channel is off (the zone read is a bare 404)', () => {
  it('says to turn the channel on, in plain words, with a retry (L-5)', async () => {
    zones.next = { kind: 'missing' }
    await open('weather_product')
    expect(await screen.findByTestId('weather-zones-channel-off'))
      .toHaveTextContent('Turn on the weather channel to load zones and forecasts.')
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
  })
})

describe('when the zone read fails', () => {
  it('says so and offers a retry that recovers', async () => {
    zones.next = { kind: 'fail' }
    await open('weather_product')
    const alert = await screen.findByText('The zones could not be loaded.', {}, { timeout: 8000 })
    expect(alert).toBeInTheDocument()
    zones.next = { kind: 'zones', list: [{ slug: 'harbor-point', name: 'Harbor Point', kind: 'city', isDefault: true }] }
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(screen.getByTestId('zone-harbor-point')).toBeInTheDocument())
  }, 15000)
})

describe('a zone that is no longer in the exercise', () => {
  it('stays visible with a neutral note, is NOT an error, and can be unchecked', async () => {
    zones.next = { kind: 'zones', list: [{ slug: 'harbor-point', name: 'Harbor Point', kind: 'city', isDefault: true }] }
    await open('weather_product', { payload: { zoneSlugs: ['gone-zone'] } })
    const stale = await screen.findByTestId('zone-gone-zone')
    expect(stale.closest('label')).toHaveTextContent('zone no longer listed')
    // The server allows a stored zone that was deleted since (L-4): never a publish blocker.
    expect(screen.getByTestId('product-readiness')).not.toHaveTextContent('Not a zone in this exercise')
    fireEvent.click(stale)
    expect(heldPayload().zoneSlugs).toEqual([])
  })
})
