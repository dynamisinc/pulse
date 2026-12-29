/** Weather story 12: the mock timeline and the live service's fail-closed guard. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resetExerciseClock, setExerciseClock } from '@/core/clock'
import { contentMockControls, resetContentMock } from '@/features/controller/content/contentMock'
import { isWeatherTimelineDto } from '../../contract/timeline'
import { fetchWeatherTimeline } from './weatherTimelineService'
import {
  MOCK_TIMELINE_REFUSED_ID,
  MOCK_TIMELINE_WARNING_ID,
  readMockWeatherTimeline,
} from './weatherTimelineMock'

beforeEach(() => {
  resetContentMock()
  setExerciseClock({ scenarioNow: () => new Date('2026-12-02T15:00:00Z') })
})
afterEach(() => resetExerciseClock())

describe('weather timeline mock', () => {
  it('answers a valid DTO whose ids all exist in the content mock, in time order', async () => {
    const dto = await fetchWeatherTimeline()
    expect(isWeatherTimelineDto(dto)).toBe(true)
    const stored = new Set(contentMockControls.snapshot().map(item => item.id))
    expect(dto.items.every(item => stored.has(item.id))).toBe(true)
    const times = dto.items.map(item =>
      item.scenarioTime === null ? Number.MAX_SAFE_INTEGER : Date.parse(item.scenarioTime))
    expect(times).toEqual([...times].sort((a, b) => a - b))
    expect(dto.items.find(item => item.id === MOCK_TIMELINE_WARNING_ID)?.state).toBe('active')
    expect(dto.items.find(item => item.id === MOCK_TIMELINE_REFUSED_ID)?.lastError)
      .toContain('was refused')
  })

  it('adds its demo items once', async () => {
    const first = await readMockWeatherTimeline()
    const second = await readMockWeatherTimeline()
    expect(second.items).toHaveLength(first.items.length)
  })
})
