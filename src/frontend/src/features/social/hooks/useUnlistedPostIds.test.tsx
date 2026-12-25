/**
 * `useUnlistedPostIds` (exercise-portal story 10): when it re-reads, what it may judge
 * missing, and what it forgets. Context, shell variant, hub and feed read are faked.
 */
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Post } from '../types/post'

const fakes = vi.hoisted(() => {
  const hub = {
    state: 'Connected' as string,
    listeners: new Set<(state: string) => void>(),
    emit(state: string) {
      hub.state = state
      for (const listener of [...hub.listeners]) listener(state)
    },
  }
  return { hub, mount: { exerciseId: 'ex-a', variant: 'full' }, resolveFeed: vi.fn() }
})

vi.mock('@/core/exerciseContext', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/exerciseContext')>()),
  useExerciseContext: () => ({ exerciseId: fakes.mount.exerciseId }),
}))
vi.mock('@/features/participant-shell/mountContract', async importOriginal => ({
  ...(await importOriginal<typeof import('@/features/participant-shell/mountContract')>()),
  useShellContext: () => ({ variant: fakes.mount.variant }),
}))
vi.mock('@/core/realtime/connection', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/realtime/connection')>()),
  realtimeConnection: {
    get state() {
      return fakes.hub.state
    },
    onStateChange(listener: (state: string) => void) {
      fakes.hub.listeners.add(listener)
      return () => {
        fakes.hub.listeners.delete(listener)
      }
    },
    subscribe: () => () => {},
    start: () => Promise.resolve(),
    stop: () => Promise.resolve(),
  },
}))
vi.mock('../services/feedService', async importOriginal => ({
  ...(await importOriginal<typeof import('../services/feedService')>()),
  resolveFeed: fakes.resolveFeed,
}))

const { useUnlistedPostIds } = await import('./useUnlistedPostIds')
const { exploreFeedStore } = await import('../explore/exploreFeedStore')

const listing = (...ids: string[]) => ids.map((id): Post => ({
  id,
  exerciseId: 'ex-a',
  authorPersonaId: 'persona-fairhavenwater',
  actingHumanId: 'human-x',
  text: id,
  counts: { reply: 0, repost: 0, like: 0 },
  createdWallClock: '2026-07-01T00:00:00.000Z',
  scenarioTime: '2033-09-04T15:00:00.000Z',
  origin: 'participant',
}))

let held: string[] = []
const getIds = () => [...held]
const mount = () => renderHook(() => useUnlistedPostIds(getIds))
const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const reads = () => fakes.resolveFeed.mock.calls.length
const focus = async () => {
  act(() => {
    window.dispatchEvent(new Event('focus'))
  })
  await tick(0)
}

beforeEach(() => {
  vi.useFakeTimers()
  exploreFeedStore.reset()
  held = ['a', 'b']
  fakes.hub.state = 'Connected'
  fakes.hub.listeners.clear()
  fakes.mount.exerciseId = 'ex-a'
  fakes.mount.variant = 'full'
  fakes.resolveFeed.mockReset()
  fakes.resolveFeed.mockResolvedValue(listing('a'))
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('useUnlistedPostIds: when it reads', () => {
  it('starts no period and reads nothing while a stream is connected', async () => {
    const interval = vi.spyOn(globalThis, 'setInterval')
    mount()
    await tick(90_000)
    await focus()
    expect(interval).not.toHaveBeenCalled()
    expect(reads()).toBe(0)
  })

  it('reads every 30 s while the hub is down, once on return, then stops', async () => {
    mount()
    act(() => fakes.hub.emit('Disconnected'))
    await tick(30_000)
    expect(reads()).toBe(1)
    await tick(30_000)
    expect(reads()).toBe(2)
    act(() => fakes.hub.emit('Connected'))
    await tick(0)
    expect(reads()).toBe(3)
    await tick(90_000)
    expect(reads()).toBe(3)
  })

  it('stops the period on unmount', async () => {
    fakes.mount.variant = 'readOnly'
    const view = mount()
    view.unmount()
    await tick(90_000)
    expect(reads()).toBe(0)
  })

  it('skips a focus re-read within 5 s of the last check', async () => {
    fakes.mount.variant = 'readOnly'
    mount()
    await focus()
    await tick(4_000)
    await focus()
    expect(reads()).toBe(1)
    await tick(1_000)
    await focus()
    expect(reads()).toBe(2)
  })
})

describe('useUnlistedPostIds: shared reads', () => {
  const mountTwo = () => renderHook(() => [useUnlistedPostIds(getIds), useUnlistedPostIds(getIds)])

  it('reads once per period for two consumers, and both learn the result', async () => {
    fakes.mount.variant = 'readOnly'
    const view = mountTwo()
    await tick(30_000)
    expect(reads()).toBe(1)
    expect(view.result.current.map(found => [...found.ids])).toEqual([['b'], ['b']])
    await tick(30_000)
    expect(reads()).toBe(2)
  })

  it('shares one new read between them on reconnect', async () => {
    mountTwo()
    act(() => fakes.hub.emit('Disconnected'))
    await tick(30_000)
    expect(reads()).toBe(1)
    act(() => fakes.hub.emit('Connected'))
    await tick(0)
    expect(reads()).toBe(2)
  })

  it('reads with nothing held on a mount with no stream (an exercise that starts empty)', async () => {
    fakes.mount.variant = 'readOnly'
    held = []
    mount()
    await tick(30_000)
    expect(reads()).toBe(1)
  })
})

describe('useUnlistedPostIds: what it judges', () => {
  beforeEach(() => {
    fakes.mount.variant = 'readOnly'
  })

  it('judges only the ids held when the read began', async () => {
    let answer: (posts: Post[]) => void = () => {}
    fakes.resolveFeed.mockImplementation(() => new Promise<Post[]>(resolve => {
      answer = resolve
    }))
    const view = mount()
    await tick(30_000)
    held = ['a', 'b', 'arrived-meanwhile']
    await act(async () => answer(listing('a')))
    expect([...view.result.current.ids]).toEqual(['b'])
  })

  it('marks nothing missing when the read fails', async () => {
    fakes.resolveFeed.mockRejectedValue(new Error('offline'))
    const view = mount()
    await tick(30_000)
    expect(reads()).toBe(1)
    expect(view.result.current.ids.size).toBe(0)
  })

  it('keeps what it found to its own exercise', async () => {
    const view = mount()
    await tick(30_000)
    expect([...view.result.current.ids]).toEqual(['b'])
    fakes.mount.exerciseId = 'ex-b'
    view.rerender()
    expect(view.result.current.ids.size).toBe(0)
  })
})

describe('useUnlistedPostIds: stale (story 19, CR-001)', () => {
  const failing = () => fakes.resolveFeed.mockRejectedValue(new Error('offline'))

  it('with no stream: stale after a failed check, fresh again after a good one', async () => {
    fakes.mount.variant = 'kiosk'
    const view = mount()
    await tick(30_000)
    expect(view.result.current.stale).toBe(false)
    failing()
    await tick(30_000)
    expect(view.result.current.stale).toBe(true)
    fakes.resolveFeed.mockResolvedValue(listing('a'))
    await tick(30_000)
    expect(view.result.current.stale).toBe(false)
  })

  it('with no stream: a hung read goes stale after two periods', async () => {
    fakes.mount.variant = 'kiosk'
    fakes.resolveFeed.mockImplementation(() => new Promise<Post[]>(() => {}))
    const view = mount()
    await tick(59_000)
    expect(view.result.current.stale).toBe(false)
    await tick(1_000)
    expect(view.result.current.stale).toBe(true)
  })

  /** The first read hangs; `settle` ends it later. The next check starts a new one. */
  const hangFirst = () => {
    const settle = { resolve: (_: Post[]) => {}, reject: (_: Error) => {} }
    fakes.resolveFeed.mockImplementationOnce(() => new Promise<Post[]>((resolve, reject) => {
      Object.assign(settle, { resolve, reject })
    }))
    return settle
  }

  it('with no stream: ignores a failure older than the latest success', async () => {
    fakes.mount.variant = 'kiosk'
    const slow = hangFirst()
    const view = mount()
    await tick(60_000)
    expect(reads()).toBe(2)
    expect(view.result.current.stale).toBe(false)
    await act(async () => slow.reject(new Error('late')))
    expect(view.result.current.stale).toBe(false)
  })

  it('with no stream: a success older than the latest failure does not clear it', async () => {
    fakes.mount.variant = 'kiosk'
    const slow = hangFirst()
    failing()
    const view = mount()
    await tick(60_000)
    expect(view.result.current.stale).toBe(true)
    await act(async () => slow.resolve(listing('a')))
    expect(view.result.current.stale).toBe(true)
  })

  it('with a stream: never stale, even while the hub is down and reads fail', async () => {
    failing()
    const view = mount()
    act(() => fakes.hub.emit('Disconnected'))
    await tick(180_000)
    expect(reads()).toBeGreaterThan(0)
    expect(view.result.current.stale).toBe(false)
  })
})
