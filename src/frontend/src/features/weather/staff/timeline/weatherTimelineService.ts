/**
 * features/weather/staff/timeline/weatherTimelineService.ts
 * ---------------------------------------------------------------------------
 * The staff timeline read (weather story 12): `GET /api/weather/timeline` (story 05), or the
 * in-memory mock under `USE_MOCK_DATA` (the one mock / live flip point every service uses). STAFF
 * world, no UI. A body that fails the contract guard throws (fail closed). No exercise id is sent:
 * the server scopes the read to the session's exercise (XC-001).
 */

import { api } from '@/core/services/api'
import { USE_MOCK_DATA } from '@/core/config/mockData'
import { isWeatherTimelineDto, type WeatherTimelineDto } from '../../contract/timeline'
import { readMockWeatherTimeline } from './weatherTimelineMock'

export async function fetchWeatherTimeline(signal?: AbortSignal): Promise<WeatherTimelineDto> {
  const body: unknown = USE_MOCK_DATA
    ? await readMockWeatherTimeline()
    : (await api.get<unknown>('/weather/timeline', { signal })).data
  if (!isWeatherTimelineDto(body)) {
    throw new Error('weather timeline: response failed its shape guard')
  }
  return body
}
