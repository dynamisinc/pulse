/**
 * LiveRegionAnnouncer: one polite region, "N new stories", at most once per 5 s.
 */
import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ANNOUNCE_WINDOW_MS, arrivalMessage, createArrivalCoalescer } from './arrivalCoalescer'
import { HOLD_MS, LiveRegionAnnouncer } from './LiveRegionAnnouncer'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

const text = () => screen.getByTestId('live-region-announcer').textContent?.trim()

describe('createArrivalCoalescer', () => {
  it('speaks at once after a quiet window, then folds a burst into one announcement per window', () => {
    const spoken: number[] = []
    const coalescer = createArrivalCoalescer(count => spoken.push(count))
    coalescer.add(1)
    expect(spoken).toEqual([1])
    coalescer.add(2)
    coalescer.add(1)
    vi.advanceTimersByTime(ANNOUNCE_WINDOW_MS - 1)
    expect(spoken).toEqual([1])
    vi.advanceTimersByTime(1)
    expect(spoken).toEqual([1, 3])
    // 120 posts/min for a minute: never more than one announcement per window.
    for (let second = 0; second < 60; second += 1) {
      coalescer.add(2)
      vi.advanceTimersByTime(1000)
    }
    expect(spoken.length).toBeLessThanOrEqual(2 + 60 / 5)
    expect(spoken.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(4 + 120)
    coalescer.dispose()
  })

  it('ignores zero, negative and non-finite counts', () => {
    const spoken: number[] = []
    const coalescer = createArrivalCoalescer(count => spoken.push(count))
    coalescer.add(0)
    coalescer.add(-3)
    coalescer.add(Number.NaN)
    coalescer.add(0.5)
    expect(spoken).toEqual([])
  })

  it.each([
    [1, '1 new story'],
    [4, '4 new stories'],
  ])('arrivalMessage(%i) => %s', (count, expected) => {
    expect(arrivalMessage(count, { one: 'story', other: 'stories' })).toBe(expected)
  })
})

describe('LiveRegionAnnouncer', () => {
  it('is one polite, atomic status region (never assertive: alerts belong to the alert bar)', () => {
    render(<LiveRegionAnnouncer arrivals={0} />)
    const region = screen.getByRole('status')
    expect(region).toHaveAttribute('aria-live', 'polite')
    expect(region).toHaveAttribute('aria-atomic', 'true')
    expect(text()).toBe('')
  })

  it('announces the arrival delta, coalesced to once per 5 s', () => {
    const { rerender } = render(<LiveRegionAnnouncer arrivals={0} />)
    rerender(<LiveRegionAnnouncer arrivals={1} />)
    expect(text()).toBe('1 new story')
    rerender(<LiveRegionAnnouncer arrivals={3} />)
    rerender(<LiveRegionAnnouncer arrivals={6} />)
    expect(text()).toBe('1 new story')
    act(() => {
      vi.advanceTimersByTime(ANNOUNCE_WINDOW_MS)
    })
    expect(text()).toBe('5 new stories')
  })

  it('a repeated identical count is still a change in the region (so it is re-announced)', () => {
    const { rerender } = render(<LiveRegionAnnouncer arrivals={0} />)
    rerender(<LiveRegionAnnouncer arrivals={2} />)
    const first = screen.getByTestId('live-region-announcer').textContent
    act(() => {
      vi.advanceTimersByTime(ANNOUNCE_WINDOW_MS)
    })
    rerender(<LiveRegionAnnouncer arrivals={4} />)
    const second = screen.getByTestId('live-region-announcer').textContent
    expect(second?.trim()).toBe('2 new stories')
    expect(second).not.toBe(first)
  })

  it('a count that goes down is a new baseline, not an announcement', () => {
    const { rerender } = render(<LiveRegionAnnouncer arrivals={5} />)
    rerender(<LiveRegionAnnouncer arrivals={0} />)
    expect(text()).toBe('')
    rerender(<LiveRegionAnnouncer arrivals={1} />)
    expect(text()).toBe('1 new story')
  })

  it('uses the channel noun', () => {
    const { rerender } = render(<LiveRegionAnnouncer arrivals={0} noun={{ one: 'product', other: 'products' }} />)
    rerender(<LiveRegionAnnouncer arrivals={2} noun={{ one: 'product', other: 'products' }} />)
    expect(text()).toBe('2 new products')
  })

  it('does not speak the extra sentence it mounted with, speaks a change, ignores empty', () => {
    const { rerender } = render(<LiveRegionAnnouncer arrivals={0} extra="Old news" />)
    expect(text()).toBe('')
    rerender(<LiveRegionAnnouncer arrivals={0} extra="1 new release to approve" />)
    expect(text()).toBe('1 new release to approve')
    rerender(<LiveRegionAnnouncer arrivals={0} extra="" />)
    expect(text()).toBe('1 new release to approve')
  })

  const noun = { one: 'release', other: 'releases' }
  const DESK = '1 new release to approve'
  const wait = (ms: number) => act(() => {
    vi.advanceTimersByTime(ms)
  })

  it('speaks a second sentence that arrives within the hold alone, after it', () => {
    const { rerender } = render(<LiveRegionAnnouncer arrivals={0} noun={noun} extra="" />)
    rerender(<LiveRegionAnnouncer arrivals={1} noun={noun} extra="" />)
    wait(500)
    rerender(<LiveRegionAnnouncer arrivals={1} noun={noun} extra={DESK} />)
    expect(text()).toBe('1 new release')
    wait(HOLD_MS - 501)
    expect(text()).toBe('1 new release')
    wait(1)
    expect(text()).toBe(DESK)
  })

  it('speaks two sentences queued during one hold once, together', () => {
    const { rerender } = render(<LiveRegionAnnouncer arrivals={0} noun={noun} extra="" />)
    rerender(<LiveRegionAnnouncer arrivals={0} noun={noun} extra="Desk open" />)
    rerender(<LiveRegionAnnouncer arrivals={3} noun={noun} extra="Desk open" />)
    rerender(<LiveRegionAnnouncer arrivals={3} noun={noun} extra={DESK} />)
    expect(text()).toBe('Desk open')
    wait(HOLD_MS)
    expect(text()).toBe(`${DESK}. 3 new releases.`)
  })

  it('never says a thing twice in a burst, and the counts add up', () => {
    const view = (arrivals: number, extra: string) =>
      <LiveRegionAnnouncer arrivals={arrivals} noun={noun} extra={extra} />
    const { rerender } = render(view(0, ''))
    const said: string[] = []
    let last = ''
    const listen = () => {
      const now = screen.getByTestId('live-region-announcer').textContent ?? ''
      if (now !== last && now !== '') said.push(now)
      last = now
    }
    // 120 a minute, and one desk sentence on the way.
    for (let count = 1; count <= 120; count += 1) {
      rerender(view(count, count < 2 ? '' : DESK))
      listen()
      wait(500)
      listen()
    }
    for (let tick = 0; tick < 20; tick += 1) {
      wait(500)
      listen()
    }
    expect(said.filter(message => message.includes('to approve'))).toHaveLength(1)
    const counts = said.flatMap(message =>
      [...message.matchAll(/(\d+) new releases?(?! to)/g)].map(match => Number(match[1])))
    expect(counts.reduce((a, b) => a + b, 0)).toBe(120)
  })

  it('takes a noun changed after mount', () => {
    const { rerender } = render(<LiveRegionAnnouncer arrivals={0} />)
    rerender(<LiveRegionAnnouncer arrivals={0} noun={noun} />)
    rerender(<LiveRegionAnnouncer arrivals={2} noun={noun} />)
    expect(text()).toBe('2 new releases')
  })

  it('does not repeat an extra sentence once its window has passed', () => {
    const { rerender } = render(<LiveRegionAnnouncer arrivals={0} extra="" />)
    rerender(<LiveRegionAnnouncer arrivals={0} extra="1 new release to approve" />)
    act(() => {
      vi.advanceTimersByTime(ANNOUNCE_WINDOW_MS)
    })
    rerender(<LiveRegionAnnouncer arrivals={2} extra="1 new release to approve" />)
    expect(text()).toBe('2 new stories')
  })
})
