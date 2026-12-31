/**
 * features/exerciseLifecycleAdmin/services/orgExercisesService.test.ts
 * ---------------------------------------------------------------------------
 * The WIRE CONTRACT and the error/validation branches, with
 * `@/core/services/api` mocked so the responses (and failures) can be dictated.
 * The sibling `.default.test.ts` covers the shipped mock-adapter path.
 *
 * The point of mocking the client here is the REQUEST half: these cases pin the
 * URL, the method and the body shape the live `/api/org/*` endpoints will
 * receive, which the mock adapter (short-circuiting inside axios) cannot prove
 * on its own. Getting that wrong is the mock/live divergence that only shows up
 * the day the flag flips off.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { AxiosError } from 'axios'
import { api } from '@/core/services/api'
import {
  OrgExerciseError,
  archiveOrgExercise,
  createOrgExercise,
  deleteOrgExercise,
  duplicateOrgExercise,
  getOrgExercises,
  isExerciseNotFoundError,
  isNotCompletedError,
  isNotDeletableError,
  isSignedInToItError,
  renameOrgExercise,
} from './orgExercisesService'

vi.mock('@/core/services/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn() },
}))

const mockedGet = vi.mocked(api.get)
const mockedPost = vi.mocked(api.post)
const mockedPatch = vi.mocked(api.patch)

/** Builds an axios-shaped rejection with a given status + body. */
function httpError(status: number, data: unknown): AxiosError {
  const error = new AxiosError(`Request failed with status code ${status}`)
  error.response = {
    status,
    statusText: '',
    data,
    headers: {},
    config: { headers: {} } as never,
  }
  // `axios.isAxiosError` checks this flag.
  error.isAxiosError = true
  return error
}

beforeEach(() => {
  vi.resetAllMocks()
})

describe('getOrgExercises — the wire contract', () => {
  it('GETs /org/exercises with NO id, query or organization parameter', async () => {
    mockedGet.mockResolvedValue({ data: [] })

    await getOrgExercises()

    expect(mockedGet).toHaveBeenCalledTimes(1)
    const [url] = mockedGet.mock.calls[0] ?? []
    // There is no by-id route on the org tier, deliberately — no IDOR surface
    // on the org axis. A path with an id in it would be a contract break, not a
    // convenience.
    expect(url).toBe('/org/exercises')
  })

  it('projects null hostname/createdAt to undefined rather than a fabricated value', async () => {
    mockedGet.mockResolvedValue({
      data: [{ exerciseId: 'e1', name: 'Old Run', status: 'archived', hostname: null, createdAt: null }],
    })

    const [row] = await getOrgExercises()

    expect(row?.hostname).toBeUndefined()
    expect(row?.createdAt).toBeUndefined()
  })

  it('carries canManage through when sent and leaves it undefined when absent (WR-005)', async () => {
    mockedGet.mockResolvedValue({
      data: [
        { exerciseId: 'e1', name: 'A', status: 'build', canManage: false },
        { exerciseId: 'e2', name: 'B', status: 'build' },
      ],
    })

    const rows = await getOrgExercises()

    expect(rows[0]?.canManage).toBe(false)
    expect(rows[1]?.canManage).toBeUndefined()
  })

  it('carries an UNRECOGNISED status through instead of rejecting the whole response', async () => {
    // The narrowing is deliberately deferred to the row that renders it: one odd
    // literal must not blank the organization's entire portfolio on a
    // backend-ahead deploy.
    mockedGet.mockResolvedValue({
      data: [
        { exerciseId: 'e1', name: 'Known', status: 'build' },
        { exerciseId: 'e2', name: 'Odd', status: 'quantum-superposition' },
      ],
    })

    const rows = await getOrgExercises()

    expect(rows).toHaveLength(2)
    expect(rows[1]?.status).toBe('quantum-superposition')
  })

  it('fails closed on a malformed body rather than serving a partial list', async () => {
    mockedGet.mockResolvedValue({ data: [{ exerciseId: 'e1' }] })

    const caught = await getOrgExercises().catch((error: unknown) => error)

    expect(caught).toBeInstanceOf(OrgExerciseError)
  })

  it('surfaces the transport status so the surface can distinguish 401/403 from a network drop', async () => {
    mockedGet.mockRejectedValue(httpError(403, { message: 'Forbidden.' }))

    const caught = await getOrgExercises().catch((error: unknown) => error)

    expect(caught).toBeInstanceOf(OrgExerciseError)
    expect((caught as OrgExerciseError).status).toBe(403)
    expect((caught as OrgExerciseError).serverMessage).toBe('Forbidden.')
  })
})

describe('createOrgExercise — the wire contract', () => {
  const CREATED = {
    data: {
      exercise: { exerciseId: 'e9', name: 'New Run', status: 'build', hostname: 'new-run' },
      assignedRole: 'planner',
    },
  }

  it('POSTs to /org/exercises with the trimmed name and NOTHING else it does not own', async () => {
    mockedPost.mockResolvedValue(CREATED)

    await createOrgExercise({ name: '  New Run  ' })

    const [url, body] = mockedPost.mock.calls[0] ?? []
    expect(url).toBe('/org/exercises')
    // No organizationId, no status, no exerciseId: the tenant is the caller's
    // own (server-resolved), the status is always `build`, the id is generated.
    // If a field ever appears here that the client decided, this fails.
    expect(body).toEqual({ name: 'New Run' })
  })

  it('OMITS a blank hostname so the server takes its allocate-one path', async () => {
    mockedPost.mockResolvedValue(CREATED)

    await createOrgExercise({ name: 'New Run', hostname: '   ' })

    const [, body] = mockedPost.mock.calls[0] ?? []
    // Sending `hostname: ""` would be a proposal of an invalid host, i.e. a 400,
    // instead of "you pick one".
    expect(body).toEqual({ name: 'New Run' })
    expect(Object.keys(body as object)).not.toContain('hostname')
  })

  it('sends a proposed hostname when there is one', async () => {
    mockedPost.mockResolvedValue(CREATED)

    await createOrgExercise({ name: 'New Run', hostname: ' new-run ' })

    expect(mockedPost.mock.calls[0]?.[1]).toEqual({ name: 'New Run', hostname: 'new-run' })
  })

  it('maps a 409 to a status the form can recognise as the recoverable one', async () => {
    mockedPost.mockRejectedValue(httpError(409, { message: 'Hostname already in use.' }))

    const caught = await createOrgExercise({ name: 'X', hostname: 'taken' })
      .catch((error: unknown) => error)

    expect((caught as OrgExerciseError).status).toBe(409)
    expect((caught as OrgExerciseError).serverMessage).toBe('Hostname already in use.')
  })

  it('fails closed on a 201 whose body is not the documented shape', async () => {
    mockedPost.mockResolvedValue({ data: { assignedRole: 'planner' } })

    const caught = await createOrgExercise({ name: 'X' }).catch((error: unknown) => error)

    expect(caught).toBeInstanceOf(OrgExerciseError)
  })
})

describe('row actions — the wire contract (story 22)', () => {
  const ROW = { data: { exerciseId: 'e1', name: 'Renamed', status: 'live' } }

  it('PATCHes /org/exercises/{id} with ONLY the trimmed name', async () => {
    mockedPatch.mockResolvedValue(ROW)

    const row = await renameOrgExercise('e1', '  Renamed  ')

    const [url, body] = mockedPatch.mock.calls[0] ?? []
    expect(url).toBe('/org/exercises/e1')
    // An exercise id in the path (server allow-listed and tenant-checked), and
    // never an organization id anywhere.
    expect(body).toEqual({ name: 'Renamed' })
    expect(row.name).toBe('Renamed')
  })

  it('URL-encodes the id so it can only ever be one path segment', async () => {
    mockedPatch.mockResolvedValue(ROW)

    await renameOrgExercise('a/b', 'X')

    expect(mockedPatch.mock.calls[0]?.[0]).toBe('/org/exercises/a%2Fb')
  })

  it('POSTs /org/exercises/{id}/archive with no body', async () => {
    mockedPost.mockResolvedValue({ data: { exerciseId: 'e1', name: 'Done', status: 'archived' } })

    const row = await archiveOrgExercise('e1')

    const [url, body] = mockedPost.mock.calls[0] ?? []
    expect(url).toBe('/org/exercises/e1/archive')
    expect(body).toBeUndefined()
    expect(row.status).toBe('archived')
  })

  it('delete POSTs the typed name, trimmed, and tells its two refusals apart', async () => {
    mockedPost.mockResolvedValueOnce({ data: '' })
    mockedPost.mockRejectedValueOnce(httpError(409, { reason: 'not-deletable' }))
    mockedPost.mockRejectedValueOnce(httpError(409, { reason: 'signed-in-to-it' }))

    await deleteOrgExercise('e1', ' One ')
    const [url, body] = mockedPost.mock.calls[0] ?? []
    expect(url).toBe('/org/exercises/e1/delete')
    expect(body).toEqual({ confirmName: 'One' })

    const ran = await deleteOrgExercise('e1', 'One').catch((error: unknown) => error)
    const inside = await deleteOrgExercise('e1', 'One').catch((error: unknown) => error)
    expect([isNotDeletableError(ran), isSignedInToItError(ran)]).toEqual([true, false])
    expect([isNotDeletableError(inside), isSignedInToItError(inside)]).toEqual([false, true])
  })

  it('duplicates with the trimmed name, and refuses an answer without the counts', async () => {
    const exercise = { exerciseId: 'e9', name: 'Copy of One', status: 'build' }
    const copied = {
      personas: 1, posts: 2, stories: 3, runSheetItems: 4, runSheetItemsLeftOut: 0, repliesToFix: 0, filesMissing: 0,
    }
    mockedPost.mockResolvedValueOnce({ data: { exercise, copied } })
    mockedPost.mockResolvedValueOnce({ data: { exercise } })

    const result = await duplicateOrgExercise('e1', ' Copy of One ')
    const [url, body] = mockedPost.mock.calls[0] ?? []
    expect(url).toBe('/org/exercises/e1/duplicate')
    expect(body).toEqual({ name: 'Copy of One' })
    expect(result.exercise).toMatchObject(exercise)
    expect(result.copied).toEqual(copied)
    await expect(duplicateOrgExercise('e1', 'X')).rejects.toThrow('malformed')
  })

  it('recognises the 409 not-completed reason, and a 404', async () => {
    mockedPost.mockRejectedValueOnce(httpError(409, { reason: 'not-completed' }))
    mockedPost.mockRejectedValueOnce(httpError(404, ''))

    const notCompleted = await archiveOrgExercise('e1').catch((error: unknown) => error)
    const notFound = await archiveOrgExercise('e2').catch((error: unknown) => error)

    expect((notCompleted as OrgExerciseError).reason).toBe('not-completed')
    expect(isNotCompletedError(notCompleted)).toBe(true)
    expect(isExerciseNotFoundError(notFound)).toBe(true)
    expect(isNotCompletedError(notFound)).toBe(false)
  })

  it('carries a 400 reason through for the rename dialog to show', async () => {
    mockedPatch.mockRejectedValue(httpError(400, 'name is required.'))

    const caught = await renameOrgExercise('e1', ' ').catch((error: unknown) => error)

    expect((caught as OrgExerciseError).status).toBe(400)
    expect((caught as OrgExerciseError).serverMessage).toBe('name is required.')
  })

  it('fails closed on a 200 whose body is not a row', async () => {
    mockedPatch.mockResolvedValue({ data: {} })

    const caught = await renameOrgExercise('e1', 'X').catch((error: unknown) => error)

    expect(caught).toBeInstanceOf(OrgExerciseError)
  })
})
