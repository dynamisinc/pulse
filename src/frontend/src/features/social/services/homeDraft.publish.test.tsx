/**
 * The kept Home draft must never be sent twice: the LIVE publish is held open while the
 * composer unmounts (a visit to `/alerts`) and remounts.
 */
import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { runSessionResets } from '@/core/auth/sessionReset'
import { useComposePost } from '../hooks/useComposePost'
import { publishPost } from './livePostActions'

vi.mock('@/core/config/mockData', () => ({ USE_MOCK_DATA: false }))
vi.mock('./livePostActions', async importOriginal => ({
  ...await importOriginal<typeof import('./livePostActions')>(),
  publishPost: vi.fn(),
}))
vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-live', timeZone: 'UTC' }),
}))
vi.mock('@/core/auth', () => ({
  useSession: () => ({
    personaId: 'persona-a', accountId: 'acct-a', actingHumanId: 'human-a', isReadOnly: false,
  }),
}))

let fail: (reason: unknown) => void = () => {}

beforeEach(() => {
  runSessionResets()
  vi.mocked(publishPost).mockReset()
  vi.mocked(publishPost).mockImplementation(() => new Promise((_resolve, reject) => {
    fail = reject
  }))
})

const compose = () => renderHook(() => useComposePost({ keepDraft: true }))

function postAndLeave() {
  const first = compose()
  act(() => first.result.current.setText('Water is over the road'))
  act(() => first.result.current.publish())
  first.unmount()
}

describe('a publish in flight across a remount', () => {
  it('keeps the new composer locked until it settles, and sends once', async () => {
    postAndLeave()

    const second = compose()
    expect(second.result.current.text).toBe('Water is over the road')
    expect(second.result.current.isPublishing).toBe(true)
    expect(second.result.current.canPublish).toBe(false)
    act(() => second.result.current.publish())
    expect(publishPost).toHaveBeenCalledTimes(1)

    await act(async () => fail(new Error('offline')))

    expect(second.result.current.isPublishing).toBe(false)
    expect(second.result.current.canPublish).toBe(true)
    expect(second.result.current.text).toBe('Water is over the road')
    expect(publishPost).toHaveBeenCalledTimes(1)
  })

  it('a session reset releases the lock, and a late settle does not touch the next one', async () => {
    postAndLeave()
    const failFirst = fail
    act(() => runSessionResets())

    const next = compose()
    expect(next.result.current.canPublish).toBe(false) // empty, not locked
    expect(next.result.current.isPublishing).toBe(false)
    act(() => next.result.current.setText('new session'))
    act(() => next.result.current.publish())
    await act(async () => failFirst(new Error('late')))

    expect(next.result.current.isPublishing).toBe(true)
  })
})
