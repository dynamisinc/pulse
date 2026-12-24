/**
 * The LIVE reorder call: the exact F07 route and body, and a 409 read as a conflict.
 */
import { AxiosError } from 'axios'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { api } from '@/core/services/api'
import { CONTENT_LIST_LIMIT, readContentList } from '../content/contentService'
import { ContentApiError } from '../content/types'
import { reorderFeatured } from './reorderService'

vi.mock('@/core/config/mockData', () => ({ USE_MOCK_DATA: false }))
vi.mock('@/core/services/api', () => ({ api: { get: vi.fn(), post: vi.fn() } }))

beforeEach(() => {
  vi.mocked(api.get).mockReset()
  vi.mocked(api.post).mockReset()
})

describe('readContentList (live)', () => {
  it('counts the raw response, before malformed rows are dropped', async () => {
    const rows = Array.from({ length: CONTENT_LIST_LIMIT }, () => ({ broken: true }))
    vi.mocked(api.get).mockResolvedValue({ data: rows })
    const read = await readContentList({ channel: 'news', status: 'published', outletId: '', kind: '' })
    expect(read.items).toEqual([])
    expect(read.rawCount).toBe(CONTENT_LIST_LIMIT)
  })
})

describe('reorderFeatured (live)', () => {
  it('posts the whole order for the news channel, with no exercise id', async () => {
    vi.mocked(api.post).mockResolvedValue({ data: [] })
    await reorderFeatured(['b', 'a'])
    expect(api.post).toHaveBeenCalledWith(
      '/content-items/feature/reorder',
      { ids: ['b', 'a'], channel: 'news' },
    )
  })

  it('turns a 409 into a conflict', async () => {
    vi.mocked(api.post).mockRejectedValue(new AxiosError('x', '409', undefined, undefined, {
      status: 409,
      data: { errors: ['The featured items changed while saving. Reload and try again.'] },
      statusText: '',
      headers: {},
      config: {} as never,
    }))
    const failure = await reorderFeatured(['a']).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(ContentApiError)
    expect(failure).toMatchObject({ kind: 'conflict', status: 409 })
  })
})
