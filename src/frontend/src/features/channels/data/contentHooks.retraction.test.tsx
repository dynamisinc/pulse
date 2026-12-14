/**
 * `useContentItem` and retraction (news 08 Gate 1, Critical): the CACHE is the source of truth for
 * "retracted". A read that started before the `ContentRetracted` frame can never write the
 * published body into the cache afterwards (it is cancelled), a hook mounted later reads the
 * tombstone on its first render, and a restore still shows the article again.
 *
 * Every test logs EVERY render of the hook and asserts the published content never shows after
 * the frame, plus the cache (not only the final state).
 */

import { StrictMode, type ReactNode } from 'react'
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { AxiosResponse } from 'axios'
import { useExerciseContext } from '@/core/exerciseContext'
import { api } from '@/core/services/api'
import type { ChannelContentDto } from '../contract'
import { MOCK_PUBLISHED_ARTICLE } from '../mocks'
import {
  FakeConnection,
  deferred,
  makeWrapper,
  manualFrames,
  retractedFrame,
  revisedFrame,
  summary,
} from './dataTestUtils'
import { contentItemKey } from './queryKeys'
import { toTombstone } from './streamMerge'
import { useContentItem, type UseContentItemResult } from './useContentItem'

vi.mock('@/core/exerciseContext', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/exerciseContext')>()
  return { ...actual, useExerciseContext: vi.fn() }
})

const ITEM = MOCK_PUBLISHED_ARTICLE
const BODY_MARK = ITEM.headline
const SLUG = 'emergency-call-delays'

beforeEach(() => {
  ;(useExerciseContext as Mock).mockReturnValue({ exerciseId: 'ex-1', timeZone: 'America/Chicago' })
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function setup() {
  const connection = new FakeConnection()
  const frames = manualFrames()
  const options = { stream: { connection, scheduleFrame: frames.scheduleFrame } }
  const made = makeWrapper()
  const Strict = ({ children }: { children: ReactNode }) => (
    <StrictMode><made.Wrapper>{children}</made.Wrapper></StrictMode>
  )
  const log: UseContentItemResult[] = []
  const mount = () => renderHook(() => {
    const result = useContentItem('news', 'newsline-7', SLUG, options)
    log.push(result)
    return result
  }, { wrapper: Strict })
  const cacheText = () => JSON.stringify(
    made.client.getQueryData(contentItemKey('ex-1', 'news', 'newsline-7', SLUG)),
  )
  const retract = () => act(() => {
    connection.emit('ContentRetracted', retractedFrame(ITEM))
    frames.tick()
  })
  return { connection, frames, client: made.client, log, mount, cacheText, retract }
}

const ok = (data: unknown) => ({ data }) as AxiosResponse
const TOMBSTONE = toTombstone(ITEM, retractedFrame(ITEM))

describe('a read in flight when the retraction arrives', () => {
  it('cannot write the stale body into the cache (no remount), and the follow-up still runs', async () => {
    const t = setup()
    const held = deferred<AxiosResponse>()
    let reads = 0
    vi.spyOn(api, 'get').mockImplementation(() => {
      reads += 1
      if (reads === 1) return Promise.resolve(ok(ITEM))
      if (reads === 2) return held.promise
      return Promise.resolve(ok(TOMBSTONE))
    })
    const view = t.mount()
    await waitFor(() => expect(view.result.current.status).toBe('found'))

    // A revise starts a refetch that is held in flight and will resolve with the stale body.
    // Timers are faked from here so the throttle window is driven, never waited on.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    act(() => {
      t.connection.emit('ContentRevised', revisedFrame(ITEM))
      t.frames.tick()
    })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(reads).toBe(2)
    const mark = t.log.length
    t.retract()
    expect(view.result.current.status).toBe('tombstone')
    expect(t.cacheText()).not.toContain(BODY_MARK)

    await act(async () => { held.resolve(ok(ITEM)) })
    // The cancelled read did not write: cache still the tombstone, page still the tombstone.
    expect(t.cacheText()).not.toContain(BODY_MARK)
    expect(view.result.current.status).toBe('tombstone')

    // The follow-up revalidation still runs, one throttle window later (driven, not waited).
    await act(async () => { await vi.advanceTimersByTimeAsync(2100) })
    expect(reads).toBe(3)
    expect(t.cacheText()).not.toContain(BODY_MARK)
    for (const render of t.log.slice(mark)) {
      expect(render.item).toBeUndefined()
      expect(JSON.stringify(render.tombstone ?? null)).not.toContain(BODY_MARK)
    }
  })
})

describe('remounting the hook after a retraction', () => {
  it('renders the tombstone on the FIRST render, never the cached article', async () => {
    const t = setup()
    const held = deferred<AxiosResponse>()
    let reads = 0
    vi.spyOn(api, 'get').mockImplementation(() => {
      reads += 1
      if (reads === 1) return Promise.resolve(ok(ITEM))
      if (reads === 2) return held.promise
      return new Promise<AxiosResponse>(() => undefined) // the remount's read never lands
    })
    const first = t.mount()
    await waitFor(() => expect(first.result.current.status).toBe('found'))
    act(() => {
      t.connection.emit('ContentRevised', revisedFrame(ITEM))
      t.frames.tick()
    })
    await waitFor(() => expect(reads).toBe(2))
    t.retract()
    await act(async () => { held.resolve(ok(ITEM)) })

    // The reader leaves (the pending revalidation is dropped with the unmount) and comes back.
    first.unmount()
    const mark = t.log.length
    const second = t.mount()
    expect(second.result.current.status).toBe('tombstone')
    expect(second.result.current.item).toBeUndefined()
    expect(t.cacheText()).not.toContain(BODY_MARK)
    await waitFor(() => expect(reads).toBe(3))
    for (const render of t.log.slice(mark)) {
      expect(render.item).toBeUndefined()
      expect(render.status).toBe('tombstone')
    }
  })
})

describe('retract, then restore', () => {
  it('shows the article again after ContentPublished (no stuck tombstone), also after a remount', async () => {
    const t = setup()
    let truth: unknown = ITEM
    vi.spyOn(api, 'get').mockImplementation(() => Promise.resolve(ok(truth)))
    const first = t.mount()
    await waitFor(() => expect(first.result.current.status).toBe('found'))
    truth = TOMBSTONE
    t.retract()
    await waitFor(() => expect(first.result.current.status).toBe('tombstone'))

    truth = { ...ITEM } as ChannelContentDto
    act(() => {
      t.connection.emit('ContentPublished', summary({
        id: ITEM.id, channelId: 'news', permalink: ITEM.permalink,
      }))
      t.frames.tick()
    })
    await waitFor(() => expect(first.result.current.status).toBe('found'))

    // Retract again, leave, restore while away, return: the remount's read shows the article.
    truth = TOMBSTONE
    t.retract()
    await waitFor(() => expect(first.result.current.status).toBe('tombstone'))
    first.unmount()
    truth = ITEM
    const second = t.mount()
    expect(second.result.current.status).toBe('tombstone')
    await waitFor(() => expect(second.result.current.status).toBe('found'))
  })
})
