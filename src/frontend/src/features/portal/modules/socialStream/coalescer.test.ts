/**
 * Story 10 (#774) "Burst-safe" and "Pause": the coalescer's rules, with fake timers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCoalescer } from './coalescer'

interface Item { readonly id: string, readonly at: number }
const item = (at: number): Item => ({ id: `i${at}`, at })
/** The newest twenty of items 1..n, newest first. */
const upTo = (n: number) =>
  Array.from({ length: Math.min(n, 20) }, (_, index) => item(n - index))

function make() {
  const store = createCoalescer<Item>({ size: 5, key: i => i.id, time: i => i.at })
  let publishes = 0
  store.subscribe(() => { publishes += 1 })
  const push = (n: number, isGone?: (i: Item) => boolean) =>
    store.push({ items: upTo(n), settled: true, failed: false, isGone })
  const ids = () => store.getSnapshot().slots.map(slot => slot?.id ?? null)
  return { store, push, ids, publishes: () => publishes }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('coalescer: at most one visual update per 4 s', () => {
  it('shows the first content at once, then only the newest five each window', () => {
    const t = make()
    t.push(5)
    expect(t.ids()).toEqual(['i5', 'i4', 'i3', 'i2', 'i1'])
    const before = t.publishes()

    for (let n = 6; n <= 13; n += 1) {
      t.push(n)
      vi.advanceTimersByTime(499)
    }
    expect(t.publishes()).toBe(before)
    vi.advanceTimersByTime(10)
    expect(t.publishes()).toBe(before + 1)
    expect(t.ids()).toEqual(['i13', 'i12', 'i11', 'i10', 'i9'])
  })

  it('does not publish when the newest five did not change', () => {
    const t = make()
    t.push(5)
    const before = t.publishes()
    vi.advanceTimersByTime(10_000)
    t.push(5)
    expect(t.publishes()).toBe(before)
  })
})

describe('coalescer: pause and hold', () => {
  it('stops while paused and applies the latest on resume', () => {
    const t = make()
    t.push(5)
    t.store.setPaused(true)
    t.push(9)
    vi.advanceTimersByTime(20_000)
    expect(t.ids()[0]).toBe('i5')
    t.store.setPaused(false)
    expect(t.ids()[0]).toBe('i9')
  })

  it.each(['pointer', 'focus'] as const)('never moves an item while %s holds it', source => {
    const t = make()
    t.push(5)
    t.store.setHeld(source, true)
    t.push(9)
    vi.advanceTimersByTime(20_000)
    expect(t.ids()[0]).toBe('i5')
    t.store.setHeld(source, false)
    expect(t.ids()[0]).toBe('i9')
  })

  it('stays held until both pointer and focus have left', () => {
    const t = make()
    t.push(5)
    t.store.setHeld('pointer', true)
    t.store.setHeld('focus', true)
    t.push(9)
    vi.advanceTimersByTime(5_000)
    t.store.setHeld('pointer', false)
    expect(t.ids()[0]).toBe('i5')
  })

  it('blanks a removed item in place at once, even while paused', () => {
    const t = make()
    t.push(5)
    t.store.setPaused(true)
    t.push(5, i => i.id === 'i4')
    expect(t.ids()).toEqual(['i5', null, 'i3', 'i2', 'i1'])
  })
})

describe('coalescer: first content while paused', () => {
  it('takes the first content, then freezes', () => {
    const t = make()
    t.store.setPaused(true)
    t.push(5)
    expect(t.ids()[0]).toBe('i5')
    vi.advanceTimersByTime(10_000)
    t.push(9)
    expect(t.ids()[0]).toBe('i5')
  })
})

describe('coalescer: refill after everything shown is removed', () => {
  it('refills at once and starts a full new window', () => {
    const t = make()
    t.push(5)
    vi.advanceTimersByTime(3_999)
    t.push(10, i => i.at <= 5)
    expect(t.ids()).toEqual(['i10', 'i9', 'i8', 'i7', 'i6'])
    t.push(11)
    vi.advanceTimersByTime(3_999)
    expect(t.ids()[0]).toBe('i10')
    vi.advanceTimersByTime(1)
    expect(t.ids()[0]).toBe('i11')
  })
})

describe('coalescer: bounded memory', () => {
  it('forgets ids that have left the source window', () => {
    const t = make()
    for (let n = 1; n <= 500; n += 1) t.push(n)
    expect(t.store.trackedCount()).toBeLessThanOrEqual(20)
    // Still counts a genuine arrival after forgetting, and only once.
    vi.advanceTimersByTime(40_000)
    t.push(501)
    vi.advanceTimersByTime(40_000)
    const counted = t.store.getSnapshot().arrivals
    t.push(501)
    vi.advanceTimersByTime(40_000)
    expect(t.store.getSnapshot().arrivals).toBe(counted)
  })
})

describe('coalescer: polite arrival count', () => {
  it('rises at most every 30 s, counting every arrival seen between', () => {
    const t = make()
    t.push(5)
    expect(t.store.getSnapshot().arrivals).toBe(0)

    const raised: { second: number, total: number }[] = []
    let last = 0
    // Two posts a second for 90 s.
    for (let second = 1; second <= 90; second += 1) {
      vi.advanceTimersByTime(1_000)
      t.push(5 + second * 2)
      const total = t.store.getSnapshot().arrivals
      if (total !== last) raised.push({ second, total })
      last = total
    }
    expect(raised.length).toBeGreaterThanOrEqual(3)
    expect(raised.length).toBeLessThanOrEqual(4)
    for (let i = 1; i < raised.length; i += 1) {
      expect((raised[i]?.second ?? 0) - (raised[i - 1]?.second ?? 0)).toBeGreaterThanOrEqual(30)
    }
    // Nothing lost between announcements (at most the last window is still pending).
    expect(last).toBeGreaterThanOrEqual(2 * 60)
  })

  it('does not count posts that arrived while paused', () => {
    const t = make()
    t.push(5)
    t.store.setPaused(true)
    t.push(15)
    t.store.setPaused(false)
    vi.advanceTimersByTime(60_000)
    expect(t.store.getSnapshot().arrivals).toBe(0)
  })
})
