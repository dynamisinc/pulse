/**
 * Weather story 04 fresh-review CR-B: side-effect warnings on retract / restore / revise / delete.
 * The readers return [] for every response shape that carries none (the usual bodies), and the
 * live delete passes the 200 body's warnings through (204 stays []).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/core/services/api'
import { MOCK_STAFF_CONTENT } from '@/features/channels/mocks'
import { createLiveContentService } from './contentService'
import { noticeWithWarnings, sideEffectWarningsOf } from './sideEffectWarnings'

afterEach(() => { vi.restoreAllMocks() })

describe('sideEffectWarningsOf', () => {
  it('reads the strings of a sideEffectWarnings array', () => {
    expect(sideEffectWarningsOf({ id: 'x', sideEffectWarnings: ['alert: lifecycle_busy.', 3, null] }))
      .toEqual(['alert: lifecycle_busy.'])
  })

  it.each([undefined, null, '', 'text', {}, { sideEffectWarnings: 'not a list' }])('is empty for %j', body => {
    expect(sideEffectWarningsOf(body)).toEqual([])
  })
})

describe('noticeWithWarnings', () => {
  it('keeps the notice alone when there is nothing to report', () => {
    expect(noticeWithWarnings('Retracted.', [])).toBe('Retracted.')
  })

  it('appends the warnings like the publish notice', () => {
    expect(noticeWithWarnings('Retracted.', ['One.', 'Two.'])).toBe('Retracted. One. Two.')
  })
})

describe('live actions', () => {
  it('delete resolves to the 200 body\'s warnings, and to [] for a 204', async () => {
    const remove = vi.spyOn(api, 'delete')
      .mockResolvedValueOnce({ data: { sideEffectWarnings: ['alert: lifecycle_failed.'] } })
      .mockResolvedValueOnce({ data: '' })
    const service = createLiveContentService()
    await expect(service.remove('a')).resolves.toEqual(['alert: lifecycle_failed.'])
    await expect(service.remove('b')).resolves.toEqual([])
    expect(remove).toHaveBeenCalledTimes(2)
  })

  it('retract keeps the item and its warnings readable', async () => {
    const item = MOCK_STAFF_CONTENT[0]
    vi.spyOn(api, 'post').mockResolvedValue({ data: { ...item, sideEffectWarnings: ['alert: kept_superseded.'] } })
    const retracted = await createLiveContentService().retract(item?.id ?? '')
    expect(retracted.id).toBe(item?.id)
    expect(sideEffectWarningsOf(retracted)).toEqual(['alert: kept_superseded.'])
  })
})
