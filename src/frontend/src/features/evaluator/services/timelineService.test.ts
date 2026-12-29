/**
 * The timeline request as it goes on the wire (story 05): `channel` and `origin` as repeated keys
 * (a comma list or `channel[]` is a 400), every other key once. Built with real axios.
 */
import axios from 'axios'
import { describe, expect, it, vi } from 'vitest'
import { api } from '@/core/services/api'
import { page, row } from '../timeline.testKit'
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
  it.each(['inappropriate', 'pii', 'real-world-reference', 'other'])(
    'keeps the takedown category %s',
    async category => {
      vi.mocked(api.get).mockResolvedValue({
        data: { ...page([]), items: [{ ...row('t', 1), takedownCategory: category }] },
      })

      const result = await fetchTimeline({ channel: [], origin: [], includeNoise: false })

      expect(result.items[0]?.takedownCategory).toBe(category)
    },
  )

  it.each<[string, object]>([
    ['unknown', { takedownCategory: '<b>spam</b>' }],
    ['wrongly cased', { takedownCategory: 'PII' }],
    ['null', { takedownCategory: null }],
    ['missing', {}],
  ])('drops a takedown category that is %s', async (_name, extra) => {
    vi.mocked(api.get).mockResolvedValue({
      data: { ...page([]), items: [{ ...row('t', 1), ...extra }] },
    })

    const result = await fetchTimeline({ channel: [], origin: [], includeNoise: false })

    expect(result.items).toEqual([row('t', 1)])
    expect(result.items[0]).not.toHaveProperty('takedownCategory')
  })
})
