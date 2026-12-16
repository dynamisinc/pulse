/**
 * features/weather/staff/services/issueUpdate.live.test.ts
 * ---------------------------------------------------------------------------
 * The LIVE issue-update path (`USE_MOCK_DATA` forced false; weather story 05 Gate 1 M-1). In its
 * own file because the mock/live flip is a module-level constant (`vi.mock` hoisting).
 *
 * Pins: a 409's readable `detail` is shown as is; a 400 (the funnel's validation, whose detail can
 * be a raw field path such as `payload.ibw: ...`) gets a fixed "create a new product" sentence (a
 * retry cannot help); any other failure gets the generic message. No field path is ever shown.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const postMock = vi.hoisted(() => vi.fn())

vi.mock('@/core/config/mockData', () => ({ USE_MOCK_DATA: false }))
vi.mock('@/core/services/api', () => ({ api: { post: postMock } }))

import { issueUpdate } from './issueUpdate'

const ID = '7f1c0c0e-0000-4000-8000-000000000001'

function httpError(status: number, detail: string): Error {
  return Object.assign(new Error(`Request failed with status code ${status}`), {
    isAxiosError: true,
    response: { status, data: { title: 'refused', detail } },
  })
}

beforeEach(() => {
  postMock.mockReset()
})

describe('issueUpdate (live) error text', () => {
  it('shows a 409 detail, the server\'s readable sentence', async () => {
    const sentence = 'This product has been replaced. Follow up the current product instead.'
    postMock.mockRejectedValue(httpError(409, sentence))

    await expect(issueUpdate(ID, 'cancel')).rejects.toMatchObject({ kind: 'conflict', message: sentence })
    expect(postMock).toHaveBeenCalledWith(`/weather/products/${ID}/issue-update`, { action: 'cancel' })
  })

  it('never shows a raw field path from a 400', async () => {
    postMock.mockRejectedValue(httpError(400, 'payload.ibw: is required for a warning'))

    const error: unknown = await issueUpdate(ID, 'upgrade').catch((caught: unknown) => caught)

    expect(error).toMatchObject({ kind: 'invalid' })
    expect((error as Error).message).not.toMatch(/payload\./)
    expect((error as Error).message).not.toMatch(/try again/i)
    expect((error as Error).message)
      .toBe('This product can\'t be copied as it stands. Create a new product instead.')
  })

  it('any other failure keeps the generic retry message', async () => {
    postMock.mockRejectedValue(httpError(500, 'payload.zoneSlugs[0]: boom'))

    await expect(issueUpdate(ID, 'update')).rejects.toMatchObject({
      kind: 'failed',
      message: 'The follow-up could not be created. Try again.',
    })
  })
})
