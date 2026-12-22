/**
 * Cold-review W-1 / W-4: the client reads story 04's real 409 (ProblemDetails with the release
 * under `item`) and a bare DTO; the mock answers in the real shape. (The keepalive pagehide save
 * was cut in the re-review fold.)
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AxiosError } from 'axios'
import { api } from '@/core/services/api'
import { MOCK_RETURNED_RELEASE_AUTHOR } from '../mocks'
import { ReleaseConflictError, readCreateFailure } from './pressErrors'
import { updateRelease } from './pressApi'
import type { ReleaseWriteBody } from './pressWriteBody'

afterEach(() => vi.restoreAllMocks())

const BODY = { version: 1 } as unknown as ReleaseWriteBody

function conflict(data: unknown): AxiosError {
  return new AxiosError('conflict', '409', undefined, undefined, {
    status: 409, data, statusText: 'Conflict', headers: {}, config: {} as never,
  })
}

async function conflictOf(data: unknown): Promise<ReleaseConflictError> {
  vi.spyOn(api, 'put').mockRejectedValueOnce(conflict(data))
  try {
    await updateRelease('r1', BODY)
  } catch (error) {
    if (error instanceof ReleaseConflictError) return error
  }
  throw new Error('expected a ReleaseConflictError')
}

describe('a 409 carries the current release', () => {
  it('under the `item` extension of ProblemDetails (story 04)', async () => {
    const error = await conflictOf({ title: 'Conflict', status: 409, errors: {}, item: MOCK_RETURNED_RELEASE_AUTHOR })
    expect(error.current?.id).toBe(MOCK_RETURNED_RELEASE_AUTHOR.id)
  })

  it('as a bare DTO too', async () => {
    expect((await conflictOf(MOCK_RETURNED_RELEASE_AUTHOR)).current?.version).toBe(4)
  })

  it('and is still a conflict, with no copy, when neither parses', async () => {
    expect((await conflictOf({ title: 'Conflict', status: 409 })).current).toBeNull()
  })

  it('the mock answers a stale PUT in the real shape', async () => {
    const stale = { orgPersonaId: MOCK_RETURNED_RELEASE_AUTHOR.orgPersonaId, headline: 'x', version: 0 }
    await expect(api.put(`/press/releases/${MOCK_RETURNED_RELEASE_AUTHOR.id}`, stale)).rejects.toBeTruthy()
    // Through the client, the mock's body is read as a copy.
    const error = await updateRelease(
      MOCK_RETURNED_RELEASE_AUTHOR.id,
      stale as unknown as ReleaseWriteBody,
    )
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ReleaseConflictError)
    expect((error as ReleaseConflictError).current?.id).toBe(MOCK_RETURNED_RELEASE_AUTHOR.id)
  })
})

describe('readCreateFailure (story 04: a 500 on create)', () => {
  const G = '3f2b8c1e-5d4a-4b7e-9c10-0a1b2c3d4e5f'
  const err = (data: unknown, headers: Record<string, string> = {}, status = 500) =>
    ({ response: { status, data, headers } })

  it('takes a Guid id from the body, else from a well-formed Location', () => {
    expect(readCreateFailure(err({ id: G }))).toEqual({ id: G, unknown: false })
    expect(readCreateFailure(err({}, { location: `/api/press/releases/${G}` })).id).toBe(G)
    expect(readCreateFailure(err({}, { location: `/api/press/releases/${G}/` })).id).toBe(G)
    expect(readCreateFailure(err({}, { location: `/api/press/releases/${G}?x=1` })).id).toBe(G)
    expect(readCreateFailure(err({}, { location: `https://host.example/api/press/releases/${G}` })).id).toBe(G)
  })

  it('an id or Location that is present but unusable is "unknown", never an id', () => {
    expect(readCreateFailure(err({ id: 'abc' }))).toEqual({ id: null, unknown: true })
    expect(readCreateFailure(err({ id: `${G}/../x` }))).toEqual({ id: null, unknown: true })
    expect(readCreateFailure(err({}, { location: '/api/press/releases/not-a-guid' })).unknown).toBe(true)
    expect(readCreateFailure(err({}, { location: `/api/other/${G}` })).unknown).toBe(true)
    expect(readCreateFailure(err({}, { location: `/api/press/releases/${G}/extra` })).unknown).toBe(true)
    expect(readCreateFailure(err({}, { location: `/evil/api/press/releases/${G}` })).unknown).toBe(true)
    expect(readCreateFailure(err({}, { location: `/x?next=/press/releases/${G}` })).unknown).toBe(true)
  })

  it('a 500 naming nothing, or any other status, is none', () => {
    expect(readCreateFailure(err({ title: 'x' }))).toEqual({ id: null, unknown: false })
    expect(readCreateFailure(err({ id: G }, {}, 503))).toEqual({ id: null, unknown: false })
  })
})
