/**
 * The kept Home draft when the post lands between the remounted composer's commit and its
 * passive effects (router navigations are transitions): the restored text must not stay
 * sendable. Rendered without `act`, which would flush the effects first.
 */
import { act, renderHook } from '@testing-library/react'
import { useLayoutEffect, startTransition } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, expect, it, vi } from 'vitest'
import { runSessionResets } from '@/core/auth/sessionReset'
import { useComposePost, type UseComposePostResult } from '../hooks/useComposePost'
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

let succeed: (value: unknown) => void = () => {}
beforeEach(() => {
  runSessionResets()
  vi.mocked(publishPost).mockReset()
  vi.mocked(publishPost).mockImplementation(() => new Promise(resolve => {
    succeed = resolve as (value: unknown) => void
  }))
})

it('clears a restored draft posted before the composer could subscribe', async () => {
  const first = renderHook(() => useComposePost({ keepDraft: true }))
  act(() => first.result.current.setText('Water is over the road'))
  act(() => first.result.current.publish())
  first.unmount()

  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false
  let latest: UseComposePostResult | undefined
  function B() {
    latest = useComposePost({ keepDraft: true })
    return null
  }
  function Network() {
    // The 201 arrives right after this commit, before passive effects run.
    useLayoutEffect(() => {
      succeed({
        id: 'p1', authorPersonaId: 'persona-a', text: 'Water is over the road',
        counts: { reply: 0, repost: 0, like: 0 }, scenarioTime: '2033-09-04T14:00:00Z',
      })
    }, [])
    return null
  }
  const host = document.createElement('div')
  const root = createRoot(host)
  try {
    startTransition(() => root.render(<><B /><Network /></>))
    await new Promise(resolve => setTimeout(resolve, 200))
    expect(latest?.text).toBe('')
    expect(latest?.canPublish).toBe(false)
    expect(publishPost).toHaveBeenCalledTimes(1)
  } finally {
    root.unmount()
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  }
})
