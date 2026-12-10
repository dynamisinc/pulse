/**
 * Story 02, OutletHome hand-off: `pending` is a STABLE array, `onMergePending` is IDEMPOTENT and
 * clears `pending` at once, and an older page fetched by "Load more" is never mistaken for a
 * live arrival.
 */
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { summary } from '@/features/channels/data/dataTestUtils'
import { splitArrivals, useHomeArrivals } from './useHomeArrivals'

const a = summary({ id: 'a' })
const b = summary({ id: 'b' })
const c = summary({ id: 'c' })
const fresh = summary({ id: 'fresh' })
const fresher = summary({ id: 'fresher' })

describe('splitArrivals', () => {
  it('before the baseline nothing is pending', () => {
    expect(splitArrivals([fresh, a], null)).toEqual({ shown: [fresh, a], pending: [] })
  })

  it('an unknown row ABOVE the last known row is an arrival; one BELOW is an older page', () => {
    const known = new Set(['a', 'b'])
    const { shown, pending } = splitArrivals([fresh, a, b, c], known)
    expect(pending.map(item => item.id)).toEqual(['fresh'])
    expect(shown.map(item => item.id)).toEqual(['a', 'b', 'c'])
  })
})

describe('useHomeArrivals', () => {
  it('keeps the SAME pending array while its ids are unchanged, across new items arrays', () => {
    const { result, rerender } = renderHook(
      ({ items }) => useHomeArrivals(items, true),
      { initialProps: { items: [a, b] } },
    )
    expect(result.current.pending).toHaveLength(0)
    rerender({ items: [fresh, a, b] })
    const first = result.current.pending
    expect(first.map(item => item.id)).toEqual(['fresh'])
    // A fresh array, same content (a revise elsewhere in the list): identity must hold.
    rerender({ items: [fresh, { ...a, headline: 'Revised' }, b] })
    expect(result.current.pending).toBe(first)
    // The empty case is one shared array.
    const empty = renderHook(() => useHomeArrivals([a], true))
    const before = empty.result.current.pending
    empty.rerender()
    expect(empty.result.current.pending).toBe(before)
  })

  it('mergePending is idempotent, clears pending, and reports the merge once', () => {
    const onMerged = vi.fn()
    const { result, rerender } = renderHook(
      ({ items }) => useHomeArrivals(items, true, onMerged),
      { initialProps: { items: [a, b] } },
    )
    rerender({ items: [fresher, fresh, a, b] })
    expect(result.current.pending).toHaveLength(2)
    act(() => {
      result.current.mergePending()
      result.current.mergePending()
    })
    expect(onMerged).toHaveBeenCalledTimes(1)
    expect(result.current.pending).toHaveLength(0)
    expect(result.current.shown.map(item => item.id)).toEqual(['fresher', 'fresh', 'a', 'b'])
    act(() => result.current.mergePending())
    expect(onMerged).toHaveBeenCalledTimes(1)
  })

  it('a later arrival after a merge is pending again; the merged ones stay shown', () => {
    const { result, rerender } = renderHook(
      ({ items }) => useHomeArrivals(items, true),
      { initialProps: { items: [a] } },
    )
    rerender({ items: [fresh, a] })
    act(() => result.current.mergePending())
    rerender({ items: [fresher, fresh, a] })
    expect(result.current.pending.map(item => item.id)).toEqual(['fresher'])
    expect(result.current.shown.map(item => item.id)).toEqual(['fresh', 'a'])
  })

  it('waits for the first settled read before taking the baseline', () => {
    const { result, rerender } = renderHook(
      ({ items, ready }) => useHomeArrivals(items, ready),
      { initialProps: { items: [] as typeof a[], ready: false } },
    )
    expect(result.current.pending).toHaveLength(0)
    rerender({ items: [a, b], ready: true })
    expect(result.current.pending).toHaveLength(0)
    expect(result.current.shown).toHaveLength(2)
  })
})
