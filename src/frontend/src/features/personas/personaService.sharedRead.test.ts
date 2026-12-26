import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/core/services/api'
import { runSessionResets } from '@/core/auth/sessionReset'
import { invalidatePersonas, SEEDED_PERSONAS, usePersonas, useStaffPersonas } from './personaService'

/** Answers `GET /personas` when told to, so a test can hold a read in flight. */
function heldReads() {
  const answers: (() => void)[] = []
  const get = vi.spyOn(api, 'get').mockImplementation(() => new Promise(resolve => {
    answers.push(() => resolve({ data: SEEDED_PERSONAS }))
  }))
  return { get, answerAll: () => act(async () => answers.splice(0).forEach(answer => answer())) }
}

describe('reads that start together', () => {
  afterEach(() => vi.restoreAllMocks())

  it('make one request, and every consumer gets the list', async () => {
    const { get, answerAll } = heldReads()
    const first = renderHook(() => usePersonas())
    const second = renderHook(() => usePersonas())
    expect(get).toHaveBeenCalledTimes(1)
    await answerAll()
    await waitFor(() => expect(first.result.current.personas).not.toHaveLength(0))
    expect(second.result.current.personas).toHaveLength(first.result.current.personas.length)
  })

  it('never share between the participant and the staff projection', () => {
    const { get } = heldReads()
    renderHook(() => usePersonas())
    renderHook(() => useStaffPersonas())
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('read again once the first has answered, and after an invalidation', async () => {
    const { get, answerAll } = heldReads()
    renderHook(() => usePersonas())
    await answerAll()
    renderHook(() => usePersonas())
    expect(get).toHaveBeenCalledTimes(2)
    act(() => invalidatePersonas())
    // One request for both mounted consumers.
    expect(get).toHaveBeenCalledTimes(3)
  })

  it('do not leave a request that hangs for the next page, or the next user', () => {
    const { get } = heldReads()
    renderHook(() => usePersonas()).unmount()
    renderHook(() => usePersonas())
    expect(get).toHaveBeenCalledTimes(2)
    runSessionResets()
    renderHook(() => usePersonas())
    expect(get).toHaveBeenCalledTimes(3)
  })
})
