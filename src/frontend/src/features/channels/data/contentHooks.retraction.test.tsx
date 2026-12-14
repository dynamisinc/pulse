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

/** A promise settled by hand, resolving or rejecting. */
function settleable() {
  let resolve!: (value: AxiosResponse) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<AxiosResponse>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('a published copy this mount has not confirmed is never exposed (fail closed)', () => {
  /** Opens the item once (published, cached), then unmounts: the retraction is never heard. */
  async function cachedThenAway(truthAfter: unknown) {
    const t = setup()
    let truth: unknown = ITEM
    const read = { held: null as ReturnType<typeof settleable> | null }
    vi.spyOn(api, 'get').mockImplementation(() => (
      read.held !== null ? read.held.promise : Promise.resolve(ok(truth))
    ))
    const first = t.mount()
    await waitFor(() => expect(first.result.current.status).toBe('found'))
    first.unmount()
    truth = truthAfter
    read.held = settleable()
    const mark = t.log.length
    const second = t.mount()
    return { t, second, held: read.held, mark }
  }

  it('shows loading, not the cached article, until the read lands with the tombstone', async () => {
    const { t, second, held, mark } = await cachedThenAway(TOMBSTONE)
    expect(second.result.current.status).toBe('loading')
    expect(second.result.current.item).toBeUndefined()
    await act(async () => { held.resolve(ok(TOMBSTONE)) })
    await waitFor(() => expect(second.result.current.status).toBe('tombstone'))
    for (const render of t.log.slice(mark)) expect(render.item).toBeUndefined()
  })

  it('a FAILED read is the error state, never the pre-mount cached article', async () => {
    const { t, second, held, mark } = await cachedThenAway(TOMBSTONE)
    await act(async () => { held.reject(new Error('network down')) })
    await waitFor(() => expect(second.result.current.status).toBe('error'))
    expect(second.result.current.item).toBeUndefined()
    for (const render of t.log.slice(mark)) expect(render.item).toBeUndefined()
  })

  it('shows the article once the post-mount read succeeds (even with identical data)', async () => {
    const { second, held } = await cachedThenAway(ITEM)
    expect(second.result.current.status).toBe('loading')
    await act(async () => { held.resolve(ok(ITEM)) })
    await waitFor(() => expect(second.result.current.status).toBe('found'))
    expect(second.result.current.item?.id).toBe(ITEM.id)
  })

  it('keeps showing the article this mount confirmed during a background refetch', async () => {
    const t = setup()
    const held = settleable()
    let reads = 0
    vi.spyOn(api, 'get').mockImplementation(() => {
      reads += 1
      return reads === 1 ? Promise.resolve(ok(ITEM)) : held.promise
    })
    const view = t.mount()
    await waitFor(() => expect(view.result.current.status).toBe('found'))
    const mark = t.log.length
    act(() => {
      t.connection.emit('ContentRevised', revisedFrame(ITEM))
      t.frames.tick()
    })
    await waitFor(() => expect(reads).toBe(2))
    expect(view.result.current.status).toBe('found')
    await act(async () => { held.reject(new Error('blip')) })
    // Even a failed background refetch leaves this mount's confirmed article on screen.
    expect(view.result.current.item?.id).toBe(ITEM.id)
    for (const render of t.log.slice(mark)) expect(render.item?.id).toBe(ITEM.id)
  })

  it('renders a cached tombstone at once on remount; a restore shows after the read', async () => {
    const t = setup()
    let truth: unknown = TOMBSTONE
    vi.spyOn(api, 'get').mockImplementation(() => Promise.resolve(ok(truth)))
    const first = t.mount()
    await waitFor(() => expect(first.result.current.status).toBe('tombstone'))
    first.unmount()
    truth = ITEM // restored while away
    const second = t.mount()
    expect(second.result.current.status).toBe('tombstone')
    await waitFor(() => expect(second.result.current.status).toBe('found'))
  })
})

describe('every baseline gets its own confirming read (key change, recreated query)', () => {
  const OTHER = {
    ...ITEM,
    id: 'other-item-id',
    slug: 'other-story',
    permalink: '/news/newsline-7/other-story',
    headline: 'The other story',
  }

  function world() {
    const made = makeWrapper()
    const connection = new FakeConnection()
    const frames = manualFrames()
    const options = { stream: { connection, scheduleFrame: frames.scheduleFrame } }
    const Strict = ({ children }: { children: ReactNode }) => (
      <StrictMode><made.Wrapper>{children}</made.Wrapper></StrictMode>
    )
    const reads: Record<string, number> = {}
    const holds: Record<string, ReturnType<typeof settleable> | undefined> = {}
    vi.spyOn(api, 'get').mockImplementation((url: string) => {
      const slug = url.endsWith(OTHER.slug) ? OTHER.slug : SLUG
      reads[slug] = (reads[slug] ?? 0) + 1
      const held = holds[slug]
      return held !== undefined ? held.promise : Promise.resolve(ok(slug === SLUG ? ITEM : OTHER))
    })
    const log: UseContentItemResult[] = []
    const mount = (slug: string, into: UseContentItemResult[] = log) => renderHook(
      ({ s }: { s: string }) => {
        const result = useContentItem('news', 'newsline-7', s, options)
        into.push(result)
        return result
      },
      { wrapper: Strict, initialProps: { s: slug } },
    )
    return { made, reads, holds, log, mount }
  }

  it('an ordinary mount makes exactly the reads it made before (StrictMode, count)', async () => {
    const w = world()
    const first = w.mount(SLUG)
    await waitFor(() => expect(first.result.current.status).toBe('found'))
    expect(w.reads[SLUG]).toBe(1)
    first.unmount()
    // A re-open (cache present): exactly ONE confirming read, not two.
    const second = w.mount(SLUG)
    await waitFor(() => expect(second.result.current.status).toBe('found'))
    await act(async () => { await Promise.resolve() })
    expect(w.reads[SLUG]).toBe(2)
  })

  it('a live hook moved to a cached, fresh slug reads once and never shows it unconfirmed', async () => {
    const w = world()
    const aLog: UseContentItemResult[] = []
    const a = w.mount(SLUG, aLog)
    await waitFor(() => expect(a.result.current.status).toBe('found'))
    const b = w.mount(OTHER.slug)
    await waitFor(() => expect(b.result.current.status).toBe('found'))
    expect(w.reads[OTHER.slug]).toBe(1)

    w.holds[OTHER.slug] = settleable()
    const mark = aLog.length
    a.rerender({ s: OTHER.slug })
    await waitFor(() => expect(w.reads[OTHER.slug]).toBe(2))
    expect(a.result.current.status).toBe('loading')
    expect(a.result.current.item).toBeUndefined()
    const beforeResolve = aLog.length
    // Nothing for the new key rendered before its confirming read landed.
    for (const render of aLog.slice(mark, beforeResolve)) expect(render.item).toBeUndefined()
    await act(async () => { w.holds[OTHER.slug]?.resolve(ok(OTHER)) })
    await waitFor(() => expect(a.result.current.status).toBe('found'))
    expect(a.result.current.item?.id).toBe(OTHER.id)
    expect(w.reads[OTHER.slug]).toBe(2)
    // A -> B -> A: back to the first slug (cached, fresh): its own confirming read too.
    w.holds[SLUG] = settleable()
    a.rerender({ s: SLUG })
    await waitFor(() => expect(w.reads[SLUG]).toBe(2))
    expect(a.result.current.status).toBe('loading')
    expect(a.result.current.item).toBeUndefined()
    await act(async () => { w.holds[SLUG]?.resolve(ok(ITEM)) })
    await waitFor(() => expect(a.result.current.status).toBe('found'))
    expect(w.reads[SLUG]).toBe(2)
  })

  it('recovers when the query is removed and recreated while mounted', async () => {
    const w = world()
    const warm = w.mount(SLUG)
    await waitFor(() => expect(warm.result.current.status).toBe('found'))
    warm.unmount()
    const live = w.mount(SLUG) // re-open: baseline above 0
    await waitFor(() => expect(live.result.current.status).toBe('found'))
    w.made.client.removeQueries({ queryKey: contentItemKey('ex-1', 'news', 'newsline-7', SLUG) })
    live.rerender({ s: SLUG })
    await waitFor(() => expect(live.result.current.status).toBe('found'))
    expect(live.result.current.item?.id).toBe(ITEM.id)
  })
})
