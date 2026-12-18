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
  it('with no anchor (empty known set) every unknown row is pending', () => {
    expect(splitArrivals([fresh, a], new Set()).pending.map(item => item.id)).toEqual(['fresh', 'a'])
  })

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

  it('a revised held story carries the CURRENT object; unchanged rows keep the same array', () => {
    const { result, rerender } = renderHook(
      ({ items }) => useHomeArrivals(items, true),
      { initialProps: { items: [a] } },
    )
    rerender({ items: [fresh, a] })
    const first = result.current.pending
    rerender({ items: [{ ...fresh }, a] })
    expect(result.current.pending).toBe(first)
    rerender({ items: [{ ...fresh, headline: 'Rewritten' }, a] })
    expect(result.current.pending).not.toBe(first)
    expect(result.current.pending[0]?.headline).toBe('Rewritten')
  })

  it('an EMPTY first load still takes a baseline: later rows are held, not shown', () => {
    const { result, rerender } = renderHook(
      ({ items, ready }) => useHomeArrivals(items, ready),
      { initialProps: { items: [] as typeof a[], ready: true } },
    )
    rerender({ items: [fresh], ready: true })
    expect(result.current.shown).toHaveLength(0)
    expect(result.current.pending.map(item => item.id)).toEqual(['fresh'])
    act(() => result.current.mergePending())
    expect(result.current.shown.map(item => item.id)).toEqual(['fresh'])
    expect(result.current.pending).toHaveLength(0)
  })

  it('every baseline row retracted, then a publish: held', () => {
    const { result, rerender } = renderHook(
      ({ items }) => useHomeArrivals(items, true),
      { initialProps: { items: [a, b] } },
    )
    rerender({ items: [] })
    rerender({ items: [fresh] })
    expect(result.current.shown).toHaveLength(0)
    expect(result.current.pending.map(item => item.id)).toEqual(['fresh'])
  })

  it('rows shown through the older-page path become known and are never counted as arrivals', () => {
    const { result, rerender } = renderHook(
      ({ items }) => useHomeArrivals(items, true),
      { initialProps: { items: [a, b] } },
    )
    rerender({ items: [a, b, c] }) // an older page
    expect(result.current.pending).toHaveLength(0)
    // The anchors a and b are retracted; c alone is now the anchor, and a new row is an arrival.
    rerender({ items: [fresh, c] })
    expect(result.current.pending.map(item => item.id)).toEqual(['fresh'])
    expect(result.current.shown.map(item => item.id)).toEqual(['c'])
  })

  it('a 120-row burst from an empty start: shown never changes, no story lost or duplicated', () => {
    const burst = Array.from({ length: 120 }, (_, i) => summary({ id: `burst-${i}` }))
    const { result, rerender } = renderHook(
      ({ items }) => useHomeArrivals(items, true),
      { initialProps: { items: [] as typeof burst } },
    )
    let items: typeof burst = []
    for (const story of burst) {
      items = [story, ...items]
      rerender({ items })
      expect(result.current.shown).toHaveLength(0)
    }
    expect(result.current.pending).toHaveLength(120)
    act(() => result.current.mergePending())
    const ids = result.current.shown.map(item => item.id)
    expect(ids).toHaveLength(120)
    expect(new Set(ids).size).toBe(120)
    expect(result.current.pending).toHaveLength(0)
  })

  it('a wholesale roll (no known row remains) re-baselines: never an empty page at any render', () => {
    const o1 = summary({ id: 'o1' })
    const o2 = summary({ id: 'o2' })
    const n1 = summary({ id: 'n1' })
    const n2 = summary({ id: 'n2' })
    const n3 = summary({ id: 'n3' })
    const log: { shown: string[]; pending: string[] }[] = []
    const { result, rerender } = renderHook(
      ({ items }) => {
        const r = useHomeArrivals(items, true)
        log.push({ shown: r.shown.map(i => i.id), pending: r.pending.map(i => i.id) })
        return r
      },
      { initialProps: { items: [o1, o2] } },
    )
    rerender({ items: [n1, n2, n3] })
    expect(result.current.shown.map(item => item.id)).toEqual(['n1', 'n2', 'n3'])
    expect(result.current.pending).toHaveLength(0)
    expect(log.every(entry => entry.shown.length > 0)).toBe(true)
    expect(log.every(entry => entry.pending.length === 0)).toBe(true)
    // Afterwards the new rows are the anchors: an arrival above them is held again.
    rerender({ items: [fresh, n1, n2, n3] })
    expect(result.current.pending.map(item => item.id)).toEqual(['fresh'])
  })

  it('a partial roll keeps the anchor logic (the remaining known row anchors)', () => {
    const { result, rerender } = renderHook(
      ({ items }) => useHomeArrivals(items, true),
      { initialProps: { items: [a, b] } },
    )
    rerender({ items: [fresh, b, c] })
    expect(result.current.pending.map(item => item.id)).toEqual(['fresh'])
    expect(result.current.shown.map(item => item.id)).toEqual(['b', 'c'])
  })

  it('a known row retracted while new rows arrive: the survivor still anchors', () => {
    const { result, rerender } = renderHook(
      ({ items }) => useHomeArrivals(items, true),
      { initialProps: { items: [a, b] } },
    )
    rerender({ items: [fresh, b] }) // a retracted, fresh arrived
    expect(result.current.shown.map(item => item.id)).toEqual(['b'])
    expect(result.current.pending.map(item => item.id)).toEqual(['fresh'])
  })
})
