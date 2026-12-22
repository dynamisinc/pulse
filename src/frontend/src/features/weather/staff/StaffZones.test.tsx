/**
 * Weather story 11 (cold review M4): the editors read zones from the STAFF route
 * `GET /api/weather/zones/staff`, which is not behind the weather channel switch. With the
 * participant routes answering the channel-off bare 404, the zones still load; the staff route is
 * called and the participant `/weather/zones` never is. Cloning a forecast needs the participant
 * site read, so that one case (only) says to turn the channel on.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import { api } from '@/core/services/api'
import { renderRunSheet } from '@/features/controller/runSheet/runSheetTestHarness'
import { resetContentMock } from '@/features/controller/content/contentMock'
import { ForecastEditor } from './ForecastEditor'
import { ProductEditor } from './ProductEditor'
import { CHANNEL_OFF_HINT } from './components/ZonePicker'
import { EditorHost, blank, weatherOutlet } from './staffTestKit'

const called: string[] = []

/** Records every weather GET; the participant routes answer the channel-off bare 404. */
function channelOff() {
  const original = api.get.bind(api)
  vi.spyOn(api, 'get').mockImplementation((url: string, config) => {
    called.push(url)
    if (url === '/weather/zones' || url === '/weather/site') {
      const cfg = { headers: {} } as InternalAxiosRequestConfig
      const response = { status: 404, statusText: 'Not Found', data: '', headers: {}, config: cfg } as AxiosResponse
      return Promise.reject(new AxiosError('Not Found', 'ERR_BAD_REQUEST', cfg, null, response))
    }
    return original(url, config)
  })
}

beforeEach(() => {
  called.length = 0
  resetContentMock()
})
afterEach(() => vi.restoreAllMocks())

describe('zones while the weather channel is off', () => {
  it('load from the staff route, and the participant route is never called', async () => {
    channelOff()
    const outlet = await weatherOutlet()
    renderRunSheet(
      <EditorHost Editor={ProductEditor} kind="weather_product" initial={blank('weather_product', outlet)} outlet={outlet} />,
    )
    expect(await screen.findByTestId('zone-kestrel-county-north')).toBeInTheDocument()
    expect(called).toContain('/weather/zones/staff')
    expect(called).not.toContain('/weather/zones')
  })

  it('the forecast editor lists them too', async () => {
    channelOff()
    const outlet = await weatherOutlet()
    renderRunSheet(
      <EditorHost Editor={ForecastEditor} kind="forecast" initial={blank('forecast', outlet)} outlet={outlet} />,
    )
    expect(await screen.findByRole('option', { name: 'Northern Kestrel County' })).toBeInTheDocument()
    expect(called).not.toContain('/weather/zones')
  })

  it('cloning a forecast is the one thing that asks to turn the channel on', async () => {
    channelOff()
    const outlet = await weatherOutlet()
    renderRunSheet(
      <EditorHost Editor={ForecastEditor} kind="forecast" initial={blank('forecast', outlet, { payload: { zoneSlug: 'kestrel-county-north' } })} outlet={outlet} />,
    )
    await screen.findByRole('option', { name: 'Northern Kestrel County' })
    fireEvent.change(screen.getByTestId('forecast-zone'), { target: { value: 'kestrel-county-north' } })
    fireEvent.click(screen.getByTestId('forecast-clone-button'))
    await waitFor(() => expect(screen.getByTestId('forecast-clone-status')).toHaveTextContent(CHANNEL_OFF_HINT))
  })
})
