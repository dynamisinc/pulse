/**
 * features/channels/data/contentHooks.outageReads.test.tsx
 * ---------------------------------------------------------------------------
 * A story retracted while ONLY the live connection is down leaves an open list and an open article
 * without waiting for the reconnect (`useOutageReads`), and those reads never cost the reader
 * anything: a failed one keeps the page, and one still waiting at the reconnect does not hold up
 * the resync.
 */
import { act, renderHook } from '@testing-library/react'
import type { AxiosResponse } from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HubConnectionState } from '@/core/realtime/connection'
import { api } from '@/core/services/api'
import { MOCK_PUBLISHED_ARTICLE } from '../mocks'
import { FakeConnection, makeWrapper, retractedFrame, summary } from './dataTestUtils'
import { toTombstone } from './streamMerge'
import { useContentItem } from './useContentItem'
import { useContentList } from './useContentList'
import { OUTAGE_READ_MS, OUTAGE_READ_SPREAD_MS } from './useOutageReads'

vi.mock('@/core/exerciseContext', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/exerciseContext')>()),
  useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'America/Chicago' }),
}))

const PERIOD = OUTAGE_READ_MS + OUTAGE_READ_SPREAD_MS
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

let connection: FakeConnection
let answer: () => Promise<unknown>
const get = () => vi.mocked(api.get)
const go = (state: HubConnectionState) => act(() => connection.setState(state))

beforeEach(() => {
  vi.useFakeTimers()
  connection = new FakeConnection()
  vi.spyOn(api, 'get').mockImplementation(() =>
    answer().then(data => ({ data }) as AxiosResponse))
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('an open list', () => {
  const [kept, retracted] = [summary(), summary()]
  const page = (...items: unknown[]) => () => Promise.resolve({ items, nextCursor: null })

  async function open() {
    answer = page(retracted, kept)
    const { result } = renderHook(
      () => useContentList({ channelId: 'news' }, { stream: { connection } }),
      { wrapper: makeWrapper().Wrapper },
    )
    await pass(5_000)
    expect(result.current.items).toHaveLength(2)
    return () => ({ status: result.current.status, ids: result.current.items.map(({ id }) => id) })
  }

  it('drops the story while the connection is still down', async () => {
    const shown = await open()
    go(HubConnectionState.Reconnecting)
    answer = page(kept)
    await pass(PERIOD)
    expect(shown()).toEqual({ status: 'ready', ids: [kept.id] })
  })

  it('keeps the page through failed reads', async () => {
    const shown = await open()
    go(HubConnectionState.Disconnected)
    answer = () => Promise.reject(new Error('Network Error'))
    await pass(4 * PERIOD)
    expect(get().mock.calls.length).toBeGreaterThan(3)
    expect(shown()).toEqual({ status: 'ready', ids: [retracted.id, kept.id] })
  })

  it('leaves a list that failed to load on its error state', async () => {
    connection.state = HubConnectionState.Disconnected
    answer = () => Promise.reject(new Error('Network Error'))
    const seen: string[] = []
    renderHook(() => {
      seen.push(useContentList({ channelId: 'news' }, { stream: { connection } }).status)
    }, { wrapper: makeWrapper().Wrapper })
    await pass(5_000)
    expect(seen.at(-1)).toBe('error')
    seen.length = 0
    await pass(4 * PERIOD)
    expect(seen).not.toContain('loading')
  })

  it('leaves a re-opened list that could not be read again on its error state', async () => {
    answer = page(kept)
    const { Wrapper } = makeWrapper()
    const seen: string[] = []
    const open = () => renderHook(() => {
      seen.push(useContentList({ channelId: 'news' }, { stream: { connection } }).status)
    }, { wrapper: Wrapper })
    const first = open()
    await pass(100)
    expect(seen.at(-1)).toBe('ready')
    first.unmount()
    connection.state = HubConnectionState.Disconnected
    answer = () => Promise.reject(new Error('Network Error'))
    open()
    await pass(5_000)
    expect(seen.at(-1)).toBe('error')
    seen.length = 0
    await pass(4 * PERIOD)
    expect(seen).not.toContain('loading')
  })

  it('reads nothing while connected, or in a hidden tab', async () => {
    await open()
    const reads = get().mock.calls.length
    await pass(4 * PERIOD)
    expect(get()).toHaveBeenCalledTimes(reads)

    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    go(HubConnectionState.Disconnected)
    await pass(4 * PERIOD)
    expect(get()).toHaveBeenCalledTimes(reads)
  })

  it('a read still waiting when the connection returns does not hold up the resync', async () => {
    const shown = await open()
    go(HubConnectionState.Disconnected)
    answer = () => new Promise(() => {})
    await pass(PERIOD)
    answer = page(kept)
    go(HubConnectionState.Connected)
    await pass(100)
    expect(shown()).toEqual({ status: 'ready', ids: [kept.id] })
  })
})

it('an open article is replaced by its notice while the connection is still down', async () => {
  const article = MOCK_PUBLISHED_ARTICLE
  answer = () => Promise.resolve(article)
  const { result } = renderHook(
    () => useContentItem('news', article.outlet.slug, article.slug, { stream: { connection } }),
    { wrapper: makeWrapper().Wrapper },
  )
  await pass(5_000)
  expect(result.current.status).toBe('found')

  go(HubConnectionState.Disconnected)
  answer = () => Promise.resolve(toTombstone(article, retractedFrame(article)))
  await pass(PERIOD)
  expect(result.current.status).toBe('tombstone')
})
