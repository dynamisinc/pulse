/**
 * `useContentItem` and the shared read confirmation (`readConfirmation.ts`): error ownership while
 * a cached published item is withheld, and the `needsRead` gate that leaves a cached tombstone or
 * not-found alone. StrictMode; every render logged; the fake transport ignores abort signals.
 */

import { StrictMode, type ReactNode } from 'react'
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { AxiosResponse } from 'axios'
import { useExerciseContext } from '@/core/exerciseContext'
import { api } from '@/core/services/api'
import { MOCK_PUBLISHED_ARTICLE } from '../mocks'
import { FakeConnection, axiosError, makeWrapper, manualFrames, retractedFrame } from './dataTestUtils'
import { toTombstone } from './streamMerge'
import { useContentItem, type UseContentItemResult } from './useContentItem'

vi.mock('@/core/exerciseContext', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/exerciseContext')>()
  return { ...actual, useExerciseContext: vi.fn() }
})

beforeEach(() => {
  ;(useExerciseContext as Mock).mockReturnValue({ exerciseId: 'ex-1', timeZone: 'America/Chicago' })
})
afterEach(() => vi.restoreAllMocks())

const ITEM = MOCK_PUBLISHED_ARTICLE
const SLUG = 'emergency-call-delays'
const ok = (data: unknown) => ({ data }) as AxiosResponse
const TOMBSTONE = toTombstone(ITEM, retractedFrame(ITEM))

function world() {
  const connection = new FakeConnection()
  const frames = manualFrames()
  const options = { stream: { connection, scheduleFrame: frames.scheduleFrame } }
  const made = makeWrapper()
  const Strict = ({ children }: { children: ReactNode }) => (
    <StrictMode><made.Wrapper>{children}</made.Wrapper></StrictMode>
  )
  const log: UseContentItemResult[] = []
  const reads: Record<string, number> = {}
  const held: { resolve: (r: AxiosResponse) => void; reject: (e: Error) => void }[] = []
  const server = {
    hold: false,
    body: (slug: string): unknown => (slug === SLUG ? ITEM : TOMBSTONE),
  }
  vi.spyOn(api, 'get').mockImplementation((url: string) => {
    const slug = url.slice(url.lastIndexOf('/') + 1)
    reads[slug] = (reads[slug] ?? 0) + 1
    const body = server.body(slug)
    if (body === 'not-found') return Promise.reject(axiosError(404))
    if (!server.hold) return Promise.resolve(ok(body))
    return new Promise<AxiosResponse>((resolve, reject) => {
      held.push({ resolve: () => resolve(ok(body)), reject })
    })
  })
  const mount = (slug = SLUG) => renderHook(({ s }: { s: string }) => {
    const result = useContentItem('news', 'newsline-7', s, options)
    log.push(result)
    return result
  }, { wrapper: Strict, initialProps: { s: slug } })
  const wait = (count: number) => waitFor(() => expect(held.length).toBe(count))
  return { made, log, reads, held, server, mount, wait }
}

describe('error ownership (a published item withheld)', () => {
  it('an EARLIER failed background refetch does not show error during the next confirming read', async () => {
    const w = world()
    const first = w.mount()
    await waitFor(() => expect(first.result.current.status).toBe('found'))
    w.server.hold = true
    act(() => { void first.result.current.refetch() })
    await w.wait(1)
    await act(async () => { w.held[0]?.reject(new Error('blip')) })
    expect(first.result.current.status).toBe('found') // confirmed data stays
    first.unmount()
    const mark = w.log.length
    const second = w.mount()
    await w.wait(2)
    expect(second.result.current.status).toBe('loading')
    expect(w.log.slice(mark).every(r => r.status === 'loading')).toBe(true)
    await act(async () => { w.held[1]?.resolve(ok(ITEM)) })
    await waitFor(() => expect(second.result.current.status).toBe('found'))
    expect(w.log.slice(mark).every(r => r.status !== 'error')).toBe(true)
  })

  it('this baseline\'s own failure is error; the retry goes loading, then the item', async () => {
    const w = world()
    const first = w.mount()
    await waitFor(() => expect(first.result.current.status).toBe('found'))
    first.unmount()
    w.server.hold = true
    const second = w.mount()
    await w.wait(1)
    await act(async () => { w.held[0]?.reject(new Error('down')) })
    await waitFor(() => expect(second.result.current.status).toBe('error'))
    expect(second.result.current.item).toBeUndefined()
    const mark = w.log.length
    act(() => { void second.result.current.refetch() })
    await w.wait(2)
    expect(second.result.current.status).toBe('loading')
    await act(async () => { w.held[1]?.resolve(ok(ITEM)) })
    await waitFor(() => expect(second.result.current.status).toBe('found'))
    expect(w.log.slice(mark).every(r => r.status !== 'error')).toBe(true)
  })
})

describe('the needsRead gate: a cached tombstone / not-found is left alone', () => {
  it.each([
    ['a tombstone', 'tomb', 'tombstone'],
    ['a not-found', 'gone', 'not-found'],
  ])('a live hook moved to a cached, fresh %s renders at once and makes no read', async (_n, slug, status) => {
    const w = world()
    w.server.body = s => (s === SLUG ? ITEM : s === 'gone' ? 'not-found' : TOMBSTONE)
    const other = w.mount(slug)
    await waitFor(() => expect(other.result.current.status).toBe(status))
    const live = w.mount(SLUG)
    await waitFor(() => expect(live.result.current.status).toBe('found'))
    const before = w.reads[slug] ?? 0
    live.rerender({ s: slug })
    expect(live.result.current.status).toBe(status)
    await act(async () => { await Promise.resolve() })
    // no confirming read: nothing about a published item is shown
    expect(w.reads[slug]).toBe(before)
  })
})

describe('a baseline never dead-ends in loading (item)', () => {
  it('S1: an earlier failed refetch, then the confirming read is cancelled (revert): it is re-read', async () => {
    const w = world()
    const first = w.mount()
    await waitFor(() => expect(first.result.current.status).toBe('found'))
    w.server.hold = true
    act(() => { void first.result.current.refetch() })
    await w.wait(1)
    await act(async () => { w.held[0]?.reject(new Error('blip')) })
    first.unmount()
    const second = w.mount()
    await w.wait(2)
    await act(async () => { await w.made.client.cancelQueries() })
    await waitFor(() => expect(w.held.length).toBeGreaterThan(2))
    expect(second.result.current.status).toBe('loading')
    await act(async () => { w.held[w.held.length - 1]?.resolve(ok(ITEM)) })
    await waitFor(() => expect(second.result.current.status).toBe('found'))
  })

  it('a baseline whose own read fails makes exactly one request and shows error', async () => {
    const w = world()
    const first = w.mount()
    await waitFor(() => expect(first.result.current.status).toBe('found'))
    first.unmount()
    w.server.hold = true
    const second = w.mount()
    await w.wait(1)
    await act(async () => { w.held[0]?.reject(new Error('down')) })
    await waitFor(() => expect(second.result.current.status).toBe('error'))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
    expect(w.held).toHaveLength(1)
    expect(second.result.current.status).toBe('error')
  })

  it('a non-revert cancel is not this baseline\'s failure: it is re-read, not parked in error', async () => {
    const w = world()
    const first = w.mount()
    await waitFor(() => expect(first.result.current.status).toBe('found'))
    first.unmount()
    w.server.hold = true
    const mark = w.log.length
    const second = w.mount()
    await w.wait(1)
    await act(async () => { await w.made.client.cancelQueries(undefined, { revert: false }) })
    await waitFor(() => expect(w.held.length).toBeGreaterThan(1))
    expect(second.result.current.status).toBe('loading')
    expect(w.log.slice(mark).every(r => r.status !== 'error')).toBe(true)
    await act(async () => { w.held[w.held.length - 1]?.resolve(ok(ITEM)) })
    await waitFor(() => expect(second.result.current.status).toBe('found'))
  })
})
