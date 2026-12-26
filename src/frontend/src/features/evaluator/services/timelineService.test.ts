/**
 * The timeline request as it goes on the wire (story 05): `channel` and `origin` as repeated keys
 * (a comma list or `channel[]` is a 400), every other key once. Built with real axios.
 */
import axios from 'axios'
import { describe, expect, it, vi } from 'vitest'
import { api } from '@/core/services/api'
import { page } from '../timeline.testKit'
import { fetchTimeline, TIMELINE_URL } from './timelineService'

vi.mock('@/core/config/mockData', () => ({ USE_MOCK_DATA: false }))
vi.mock('@/core/services/api', () => ({ api: { get: vi.fn() } }))

describe('fetchTimeline', () => {
  it('repeats channel and origin and sends single-value keys once', async () => {
    const get = vi.mocked(api.get)
    get.mockResolvedValue({ data: page([]) })

    await fetchTimeline({
      channel: ['social', 'system'],
      origin: ['inject', 'noise'],
      from: '2031-03-05T15:00:00.000Z',
      q: 'x'.repeat(120),
      includeNoise: true,
    }, 'cursor-1')

    const config = get.mock.calls[0]?.[1]
    const url = new URL(axios.getUri({ ...config, url: TIMELINE_URL }), 'https://pulse.test')
    const query = url.searchParams
    expect(query.getAll('channel')).toEqual(['social', 'system'])
    expect(query.getAll('origin')).toEqual(['inject', 'noise'])
    expect([...query.keys()].sort()).toEqual(
      ['before', 'channel', 'channel', 'from', 'includeNoise', 'origin', 'origin', 'q'],
    )
    expect(query.get('from')).toBe('2031-03-05T15:00:00.000Z')
    expect(query.get('includeNoise')).toBe('true')
    expect(query.get('q')).toHaveLength(100)
  })
})
