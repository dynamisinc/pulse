/**
 * `fetchContentPage` is where list rows enter: a row from an API that predates `payload` must come
 * out with `payload` deep-equal to `{}` (first page and a later page), so nothing downstream
 * ever sees it optional.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/core/services/api'
import { fetchContentPage } from './contentApi'
import { summary } from './dataTestUtils'

afterEach(() => vi.restoreAllMocks())

describe('fetchContentPage payload normalisation', () => {
  it.each([[null], ['c1']])('fills {} on a row without payload (cursor %j)', async cursor => {
    const { payload: _omit, ...bare } = summary()
    const { payload: _omit2, ...bare2 } = summary()
    vi.spyOn(api, 'get').mockResolvedValue({
      data: { items: [bare, bare2], nextCursor: null },
    } as never)
    const page = await fetchContentPage('news', {}, cursor)
    expect(page.items).toHaveLength(2)
    for (const row of page.items) expect(row.payload).toEqual({})
  })

  it('keeps a row that has a payload as sent', async () => {
    const row = summary({ payload: { breaking: { text: 'Levee breach' } } })
    vi.spyOn(api, 'get').mockResolvedValue({ data: { items: [row], nextCursor: null } } as never)
    const page = await fetchContentPage('news', {}, null)
    expect(page.items[0]?.payload).toEqual({ breaking: { text: 'Levee breach' } })
  })
})
