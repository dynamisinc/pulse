/**
 * LiveRegionAnnouncer: one polite region, "N new stories", at most once per 5 s.
 */
import { act, render, screen } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ANNOUNCE_WINDOW_MS, arrivalMessage, createArrivalCoalescer } from './arrivalCoalescer'
import {
  HOLD_MS,
  LiveRegionAnnouncer,
  type LiveRegionHandle,
} from './LiveRegionAnnouncer'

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

  const noun = { one: 'release', other: 'releases' }
  const DESK = '1 new release to approve'
  const wait = (ms: number) => act(() => {
    vi.advanceTimersByTime(ms)
  })

  function mountWithHandle() {
    const handle = createRef<LiveRegionHandle>()
    const view = (arrivals: number) =>
      <LiveRegionAnnouncer arrivals={arrivals} noun={noun} ref={handle} />
    const { rerender } = render(view(0))
    return {
      arrive: (count: number) => rerender(view(count)),
      push: (sentence: string) => act(() => handle.current?.push(sentence)),
    }
  }

  it('speaks a second sentence that arrives within the hold alone, after it', () => {
    const { arrive, push } = mountWithHandle()
    arrive(1)
    wait(500)
    push(DESK)
    expect(text()).toBe('1 new release')
    wait(HOLD_MS - 501)
    expect(text()).toBe('1 new release')
    wait(1)
    expect(text()).toBe(DESK)
  })

  it('speaks a sentence and arrivals queued during one hold once, together', () => {
    const { arrive, push } = mountWithHandle()
    push('Desk open')
    arrive(3)
    push(DESK)
    expect(text()).toBe('Desk open')
    wait(HOLD_MS)
    expect(text()).toBe(`${DESK}. 3 new releases.`)
  })

  it('never says a thing twice in a burst, and the counts add up', () => {
    const { arrive, push } = mountWithHandle()
    const said: string[] = []
    let last = ''
    const listen = () => {
      const now = screen.getByTestId('live-region-announcer').textContent ?? ''
      if (now !== last && now !== '') said.push(now)
      last = now
    }
    // 120 a minute, and one desk sentence on the way.
    for (let count = 1; count <= 120; count += 1) {
      arrive(count)
      if (count === 2) push(DESK)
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

  it('does not repeat a pushed sentence once its window has passed', () => {
    const { arrive, push } = mountWithHandle()
    push(DESK)
    wait(ANNOUNCE_WINDOW_MS)
    arrive(2)
    expect(text()).toBe('2 new releases')
  })
})

describe('LiveRegionAnnouncer handle (a page with several sentences)', () => {
  const noun = { one: 'release', other: 'releases' }
  const wait = (ms: number) => act(() => {
    vi.advanceTimersByTime(ms)
  })

  function mount() {
    const handle = createRef<LiveRegionHandle>()
    const view = render(<LiveRegionAnnouncer arrivals={0} noun={noun} ref={handle} />)
    const push = (...sentences: string[]) => act(() => {
      sentences.forEach(sentence => handle.current?.push(sentence))
    })
    const retract = (sentence: string) => act(() => handle.current?.retract(sentence))
    return { ...view, push, retract }
  }

  it('says every sentence pushed in one batch, in order, one per hold', () => {
    const { push } = mount()
    push('First.', 'Second.', 'Third.')
    expect(text()).toBe('First.')
    wait(HOLD_MS)
    expect(text()).toBe('Second.')
    wait(HOLD_MS)
    expect(text()).toBe('Third.')
  })

  it('changes the region again for the same sentence said after the hold', () => {
    const { push } = mount()
    const region = () => screen.getByTestId('live-region-announcer').textContent
    push('Not sent.')
    const first = region()
    wait(HOLD_MS + 1)
    push('Not sent.')
    expect(text()).toBe('Not sent.')
    expect(region()).not.toBe(first)
  })

  it('lets five sentences wait, dropping the oldest under a flood', () => {
    const { push } = mount()
    push('held', ...Array.from({ length: 7 }, (_, i) => `queued ${i}`))
    const said: string[] = []
    for (let turn = 0; turn < 7; turn += 1) {
      wait(HOLD_MS)
      const now = text() ?? ''
      if (said.at(-1) !== now) said.push(now)
    }
    expect(said).toEqual(['queued 2', 'queued 3', 'queued 4', 'queued 5', 'queued 6'])
  })

  it('says a sentence pressed for again and again only once', () => {
    const { push } = mount()
    const region = () => screen.getByTestId('live-region-announcer').textContent
    push('Write a note first.')
    const first = region()
    for (let press = 0; press < 3; press += 1) {
      wait(400)
      push('Write a note first.')
    }
    // One hold on: a queued repeat would show now (with its trailing space).
    wait(HOLD_MS)
    expect(region()).toBe(first)
  })

  it('does not queue the same sentence twice in a row behind another', () => {
    const { push } = mount()
    const region = () => screen.getByTestId('live-region-announcer').textContent
    push('held', 'waiting', 'waiting', 'waiting')
    wait(HOLD_MS)
    const first = region()
    wait(HOLD_MS)
    expect(region()).toBe(first)
  })

  it('says a sentence again when another was queued between', () => {
    const { push } = mount()
    push('held', 'A.', 'B.', 'A.')
    const said = ['held']
    for (let turn = 0; turn < 3; turn += 1) {
      wait(HOLD_MS)
      said.push(text() ?? '')
    }
    expect(said).toEqual(['held', 'A.', 'B.', 'A.'])
  })

  it('says a count twice when it is pushed for two arrivals, behind a backed-up queue', () => {
    const handle = createRef<LiveRegionHandle>()
    render(<LiveRegionAnnouncer arrivals={0} noun={noun} ref={handle} />)
    const desk = '1 new release to approve'
    const arrive = () => act(() => handle.current?.push(desk, { dedupe: false }))
    act(() => {
      ['First.', 'Second.', 'Approved.'].forEach(sentence => handle.current?.push(sentence))
    })
    const said: string[] = [text() ?? '']
    const listen = (ms: number) => {
      for (let elapsed = 0; elapsed < ms; elapsed += 500) {
        wait(500)
        const now = screen.getByTestId('live-region-announcer').textContent ?? ''
        if (said.at(-1) !== now) said.push(now)
      }
    }
    arrive()
    listen(5_000)
    arrive()
    listen(HOLD_MS * 4)
    expect(said.filter(sentence => sentence.includes(desk))).toHaveLength(2)
  })

  it('never says a queued sentence that was retracted', () => {
    const { push, retract } = mount()
    push('1 new release to approve', 'It failed.', 'Release updated.')
    retract('It failed.')
    expect(text()).toBe('1 new release to approve')
    wait(HOLD_MS)
    expect(text()).toBe('Release updated.')
  })

  it('takes a shown sentence out at once, and says what was waiting', () => {
    const { push, retract } = mount()
    push('It failed.', '1 new release to approve')
    retract('It failed.')
    expect(text()).toBe('1 new release to approve')
    retract('1 new release to approve')
    expect(text()).toBe('')
    // Nothing is held any more: the next sentence does not wait.
    push('It failed.')
    expect(text()).toBe('It failed.')
  })

  it('takes a stale sentence out after its hold, and leaves a later one alone', () => {
    const { push, retract } = mount()
    push('It failed.')
    wait(HOLD_MS * 3)
    retract('It failed.')
    expect(text()).toBe('')
    push('1 new release to approve')
    retract('It failed.')
    expect(text()).toBe('1 new release to approve')
  })

  it('leaves no timers behind when unmounted with sentences held and waiting', () => {
    const handle = createRef<LiveRegionHandle>()
    const view = render(<LiveRegionAnnouncer arrivals={0} noun={noun} ref={handle} />)
    act(() => {
      handle.current?.push('held')
      handle.current?.push('waiting')
    })
    view.rerender(<LiveRegionAnnouncer arrivals={2} noun={noun} ref={handle} />)
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    view.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})
