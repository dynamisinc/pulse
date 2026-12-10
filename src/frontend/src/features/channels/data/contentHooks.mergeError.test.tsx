/**
 * LOW-2: a merge that throws never becomes an unhandled rejection or a reader-visible failure;
 * it is reported in development only (the hook keeps working).
 */

import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi, type Mock } from 'vitest'
import type { AxiosResponse } from 'axios'
import { useExerciseContext } from '@/core/exerciseContext'
import { api } from '@/core/services/api'
import { FakeConnection, makeWrapper, manualFrames, retractedFrame, summary } from './dataTestUtils'
import { useContentList } from './useContentList'

vi.mock('@/core/exerciseContext', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/exerciseContext')>()
  return { ...actual, useExerciseContext: vi.fn() }
})

vi.mock('./streamMerge', async importOriginal => {
  const actual = await importOriginal<typeof import('./streamMerge')>()
  return {
    ...actual,
    removeRetracted: vi.fn(() => {
      throw new Error('merge exploded')
    }),
  }
})

beforeEach(() => {
  ;(useExerciseContext as Mock).mockReturnValue({ exerciseId: 'ex-1', timeZone: 'America/Chicago' })
})

afterEach(() => {
  vi.restoreAllMocks()
})

it('reports a throwing merge in development only and keeps the list working', async () => {
  const row = summary()
  vi.spyOn(api, 'get').mockResolvedValue({ data: { items: [row], nextCursor: null } } as AxiosResponse)
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const connection = new FakeConnection()
  const frames = manualFrames()
  const options = { stream: { connection, scheduleFrame: frames.scheduleFrame } }
  const { Wrapper } = makeWrapper()
  const { result } = renderHook(() => useContentList({ channelId: 'news' }, options), {
    wrapper: Wrapper,
  })
  await waitFor(() => expect(result.current.items).toHaveLength(1))
  act(() => {
    connection.emit('ContentRetracted', retractedFrame(row))
    frames.tick()
  })
  expect(error).toHaveBeenCalledWith('[channels] could not apply a stream frame', expect.any(Error))
  // The retraction is still honoured (the local memory hides the row) and the hook still works.
  expect(result.current.items).toEqual([])
  expect(result.current.status).toBe('ready')
})
