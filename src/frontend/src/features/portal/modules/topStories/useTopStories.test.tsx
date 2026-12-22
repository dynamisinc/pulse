/**
 * Story 09 (#773): `useTopStories` behaviour that needs a re-render from outside
 * (exercise switch) or rows the read guard would never let through (unlinkable).
 */
import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { useExerciseContext } from '@/core/exerciseContext'
import { useContentList, type ChannelContentSummaryDto } from '@/features/channels'
import { FakeConnection, manualFrames, summary } from '@/features/channels/data/dataTestUtils'
import { useTopStories } from './useTopStories'

vi.mock('@/core/exerciseContext', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/exerciseContext')>()
  return { ...actual, useExerciseContext: vi.fn() }
})

vi.mock('@/features/channels', async importOriginal => {
  const actual = await importOriginal<typeof import('@/features/channels')>()
  return { ...actual, useContentList: vi.fn() }
})

const connection = new FakeConnection()
const stream = { connection, scheduleFrame: manualFrames().scheduleFrame }

let list: { status: string; items: readonly ChannelContentSummaryDto[] }
const ready = (items: readonly ChannelContentSummaryDto[]) => ({ status: 'ready', items })
const exercise = (exerciseId: string) =>
  (useExerciseContext as Mock).mockReturnValue({ exerciseId, timeZone: 'America/Chicago' })

const scrollTo = (y: number) => act(() => {
  Object.defineProperty(window, 'scrollY', { value: y, configurable: true })
  window.dispatchEvent(new Event('scroll'))
})

beforeEach(() => {
  exercise('ex-1')
  ;(useContentList as Mock).mockImplementation(() => list)
  Object.defineProperty(window, 'scrollY', { value: 0, configurable: true })
})

const ids = (rows: readonly ChannelContentSummaryDto[]) => rows.map(row => row.id)

describe('useTopStories', () => {
  it('invariant: an exercise switch leaves no held row', () => {
    const mine = [1, 2, 3, 4, 5, 6, 7].map(n => summary({ id: `a${n}` }))
    list = ready(mine)
    const { result, rerender } = renderHook(() => useTopStories({ stream }))
    scrollTo(600)
    list = ready([summary({ id: 'a8' }), ...mine.slice(0, 6)])
    rerender()
    expect(ids(result.current.stories)).toEqual(ids(mine.slice(0, 6))) // held: a7 left

    exercise('ex-2')
    list = { status: 'loading', items: [] }
    rerender()
    expect(result.current.stories).toEqual([])

    list = ready([summary({ id: 'b1' })])
    rerender()
    expect(ids(result.current.stories)).toEqual(['b1'])
    expect(result.current.pendingCount).toBe(0)
  })

  it('never shows a row it cannot link in-host, followed or held', () => {
    const good = summary({ id: 'g1' })
    const bad = summary({ id: 'x1', permalink: 'https://elsewhere.example/x' })
    list = ready([bad, good])
    const { result, rerender } = renderHook(() => useTopStories({ stream }))
    expect(ids(result.current.stories)).toEqual(['g1'])
    scrollTo(600)
    list = ready([{ ...good, permalink: '//elsewhere.example/x' }])
    rerender()
    expect(result.current.stories).toEqual([])
    expect(result.current.status).toBe('empty')
  })
})
