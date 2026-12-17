/**
 * core/exerciseContext/exerciseContextResolver.orgMock.test.ts
 * ---------------------------------------------------------------------------
 * #967: on mock data, an ORG-SCOPE mock session gets what the server gives it: a `404` from
 * `/exercise-context`, never the canned exercise. (`ExerciseContextProvider` then reads the org
 * session and enters its org state.) Runs the real axios client and the real mock adapter; only
 * the mock session fixture is replaced.
 */
import { isAxiosError } from 'axios'
import { describe, expect, it, vi } from 'vitest'
import { resolveExerciseContext } from './exerciseContextResolver'

vi.mock('../auth/mockSession', () => ({ isMockSessionOrgScope: () => true }))

describe('resolveExerciseContext (mock adapter, org-scope mock session)', () => {
  it('answers 404 rather than a fake exercise', async () => {
    const error: unknown = await resolveExerciseContext().then(
      () => 'resolved',
      (failure: unknown) => failure,
    )

    expect(isAxiosError(error) && error.response?.status).toBe(404)
  })
})
