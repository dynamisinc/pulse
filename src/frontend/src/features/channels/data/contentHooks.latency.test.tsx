/**
 * The scheduler's window holds on EVERY path, with a server that takes real (simulated) time, so
 * frames land while a fetch is running: the write-during-fetch follow-up and the rerun used to
 * chain back to back, bounded only by server latency (hundreds of requests a minute).
 */

import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { AxiosResponse } from 'axios'
import { useExerciseContext } from '@/core/exerciseContext'
import { api } from '@/core/services/api'
import type { ChannelContentSummaryDto } from '../contract'
import { STREAM_REFETCH_WINDOW_MS } from './cacheWrite'
import { FakeConnection, makeWrapper, manualFrames, revisedFrame, summary } from './dataTestUtils'
import { useContentList } from './useContentList'

vi.mock('@/core/exerciseContext', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/exerciseContext')>()
  return { ...actual, useExerciseContext: vi.fn() }
})

beforeEach(() => {
  ;(useExerciseContext as Mock).mockReturnValue({ exerciseId: 'ex-1', timeZone: 'America/Chicago' })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const LATENCY_MS = 300
/** A story newer than every row on the first page, so a local insert really changes the cache. */
const newest = (i: number) =>
  summary({ publishedScenarioTime: new Date(Date.UTC(2026, 11, 3, 0, 0, i)).toISOString() })
const page = (items: ChannelContentSummaryDto[], nextCursor: string | null) =>
  ({ data: { items, nextCursor } }) as AxiosResponse

function setup() {
  const rows = [summary(), summary(), summary()]
  const log: { cursor: string | undefined; at: number }[] = []
  let latency = 0
  let clock = 0
  vi.spyOn(api, 'get').mockImplementation((_url, config) => {
    const cursor = (config?.params as Record<string, unknown> | undefined)?.cursor
    log.push({ cursor: typeof cursor === 'string' ? cursor : undefined, at: clock })
    const index = typeof cursor === 'string' ? Number(cursor.slice(1)) : 0
    const response = page([rows[index] as ChannelContentSummaryDto], index < 2 ? `c${index + 1}` : null)
    if (latency === 0) return Promise.resolve(response)
    return new Promise(resolve => setTimeout(() => resolve(response), latency))
  })
  const connection = new FakeConnection()
  const frames = manualFrames()
  const options = { stream: { connection, scheduleFrame: frames.scheduleFrame } }
  return {
    rows,
    log,
    connection,
    frames,
    options,
    slow: () => {
      latency = LATENCY_MS
    },
    tickClock: (ms: number) => {
      clock += ms
    },
  }
}

async function advance(ms: number, env: ReturnType<typeof setup>) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
  env.tickClock(ms)
}

async function loadPages(env: ReturnType<typeof setup>, pagesToLoad: number) {
  const { Wrapper } = makeWrapper()
  const hook = renderHook(
    () => useContentList({ channelId: 'news', limit: 1 }, env.options),
    { wrapper: Wrapper },
  )
  await waitFor(() => expect(hook.result.current.items).toHaveLength(1))
  for (let i = 1; i < pagesToLoad; i += 1) {
    await act(async () => {
      await hook.result.current.fetchNextPage()
    })
  }
  await waitFor(() => expect(hook.result.current.items).toHaveLength(pagesToLoad))
  return hook
}

const WINDOWS = 60_000 / STREAM_REFETCH_WINDOW_MS
// A cycle reloads the 3 loaded pages. (windows + 1 trailing + 1 the user's own) cycles at most.
const MAX_REQUESTS = (WINDOWS + 2) * 3

describe('the throttle window holds when frames land mid-fetch', () => {
  it('bounds requests for 120 same-outlet publishes over 60 s', async () => {
    const env = setup()
    const hook = await loadPages(env, 3)
    env.slow()
    vi.useFakeTimers()
    const baseline = env.log.length
    act(() => {
      void hook.result.current.refetch()
    })
    for (let i = 0; i < 120; i += 1) {
      act(() => {
        env.connection.emit('ContentPublished', newest(i))
        env.frames.tick()
      })
      await advance(500, env)
    }
    await advance(STREAM_REFETCH_WINDOW_MS * 3, env)
    const requests = env.log.length - baseline
    expect(requests).toBeLessThanOrEqual(MAX_REQUESTS)
  })

  it('bounds requests for 120 revise frames over 60 s', async () => {
    const env = setup()
    const hook = await loadPages(env, 3)
    const target = env.rows[0] as ChannelContentSummaryDto
    env.slow()
    vi.useFakeTimers()
    const baseline = env.log.length
    act(() => {
      void hook.result.current.refetch()
    })
    for (let i = 0; i < 120; i += 1) {
      act(() => {
        env.connection.emit('ContentRevised', revisedFrame(target, { headline: `Rev ${i}` }))
        env.frames.tick()
      })
      await advance(500, env)
    }
    await advance(STREAM_REFETCH_WINDOW_MS * 3, env)
    const requests = env.log.length - baseline
    expect(requests).toBeLessThanOrEqual(MAX_REQUESTS)
  })

  it('lets "Load more" complete during the stream', async () => {
    const env = setup()
    const hook = await loadPages(env, 2)
    env.slow()
    vi.useFakeTimers()
    act(() => {
      void hook.result.current.refetch()
    })
    for (let i = 0; i < 6; i += 1) {
      act(() => {
        env.connection.emit('ContentPublished', newest(i))
        env.frames.tick()
      })
      await advance(500, env)
      if (i === 2) {
        act(() => {
          void hook.result.current.fetchNextPage()
        })
      }
    }
    await advance(STREAM_REFETCH_WINDOW_MS * 3, env)
    expect(hook.result.current.items.some(row => row.id === env.rows[2]?.id)).toBe(true)
  })

  it('starts exactly one refetch after the last frame, then goes quiet', async () => {
    const env = setup()
    const hook = await loadPages(env, 3)
    env.slow()
    vi.useFakeTimers()
    act(() => {
      void hook.result.current.refetch()
    })
    let lastFrameAt = 0
    for (let i = 0; i < 20; i += 1) {
      act(() => {
        env.connection.emit('ContentPublished', newest(i))
        env.frames.tick()
      })
      lastFrameAt = env.log.length
      await advance(500, env)
    }
    await advance(STREAM_REFETCH_WINDOW_MS * 2, env)
    const cyclesAfterLastFrame = env.log.slice(lastFrameAt).filter(r => r.cursor === undefined)
    expect(cyclesAfterLastFrame).toHaveLength(1)
    const settled = env.log.length
    await advance(30_000, env)
    expect(env.log.length).toBe(settled)
  })
})
