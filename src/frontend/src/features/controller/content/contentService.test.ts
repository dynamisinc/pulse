/**
 * features/controller/content/contentService.test.ts
 * ---------------------------------------------------------------------------
 * The LIVE content service against a stubbed axios `api`: the list asks for
 * the server's maximum page
 * (`limit=200`, because the default of 50 silently truncated, review M-5) plus the filters, and a
 * failed call is translated into a typed `ContentApiError` (401 -> `unauthorized`, 409 with the
 * item -> `conflict` carrying it) whose words the UI shows.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/core/services/api'
import { MOCK_STAFF_CONTENT } from '@/features/channels/mocks'
import { CONTENT_LIST_LIMIT, createLiveContentService, translateContentError } from './contentService'
import { errorMessages } from './contentErrors'
import { ContentApiError } from './types'

afterEach(() => { vi.restoreAllMocks() })

describe('live list', () => {
  it('asks for 200 rows and sends only the set filters', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue({ data: MOCK_STAFF_CONTENT })
    const rows = await createLiveContentService().list({ channel: 'news', outletId: '', status: 'draft', kind: '' })
    expect(CONTENT_LIST_LIMIT).toBe(200)
    expect(get).toHaveBeenCalledWith('/content-items', { params: { limit: 200, channel: 'news', status: 'draft' } })
    expect(rows.length).toBe(MOCK_STAFF_CONTENT.length)
  })
})

describe('error translation', () => {
  function axiosFailure(status: number, data: unknown): unknown {
    return Object.assign(new Error('failed'), { isAxiosError: true, response: { status, data } })
  }

  it('turns a 401 into the staff-session message', () => {
    const error = translateContentError(axiosFailure(401, null))
    expect(error).toBeInstanceOf(ContentApiError)
    expect(errorMessages(error)).toEqual(['Your staff session has ended. Sign in again.'])
  })

  it('keeps the server\'s own words for a 400', () => {
    const error = translateContentError(axiosFailure(400, { errors: ['Headline is required.'] }))
    expect(errorMessages(error)).toEqual(['Headline is required.'])
  })

  it('carries the current item on a 409', () => {
    const current = MOCK_STAFF_CONTENT[0]
    const error = translateContentError(axiosFailure(409, { errors: ['Changed.'], item: current }))
    expect(error).toMatchObject({ kind: 'conflict', status: 409 })
    expect((error as ContentApiError).current?.id).toBe(current?.id)
  })
})
