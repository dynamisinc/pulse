/**
 * The reader's place when a post above it is taken down (CTL-025, D1-005). jsdom has no layout, so
 * each card is given one: 100 px high, in document order, moved by the scroll offset. The browser's
 * own anchoring, which the rail must not claim, is checked in a real browser only.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useRemovedPostIds } from '../hooks/useRemovedPostIds'
import { removedPosts } from '../services/removedPosts'
import { useHoldPlaceOnRemoval } from './useHoldPlaceOnRemoval'

const CARD = 100
/** Page above the first card: a profile header, the composer. */
let above = 0
const IDS = Array.from({ length: 20 }, (_, n) => `p${n}`)

function Page({ enabled = true }: { enabled?: boolean }) {
  useHoldPlaceOnRemoval(enabled)
  const removed = useRemovedPostIds()
  return IDS.filter(id => !removed.has(id)).map(id => <p key={id} data-post-id={id} />)
}

const scroller = document.documentElement
const topOf = (id: string) =>
  document.querySelector(`[data-post-id="${id}"]`)?.getBoundingClientRect().top

beforeEach(() => {
  let offset = 0
  above = 0
  Object.defineProperty(scroller, 'scrollTop', {
    configurable: true, get: () => offset, set: (next: number) => { offset = next },
  })
  vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => offset)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const index = [...document.querySelectorAll('[data-post-id]')].indexOf(this)
    return new DOMRect(0, above + index * CARD - offset, 300, CARD)
  })
})
afterEach(() => {
  delete (scroller as { scrollTop?: unknown }).scrollTop
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  removedPosts.resetForTests()
})

describe('without scroll anchoring in the browser', () => {
  it('holds the post being read, whether posts go above, below or at the top of the screen', () => {
    render(<Page />)
    scroller.scrollTop = 1050 // p10 is half off the top, p11 follows
    const before = topOf('p11')
    act(() => removedPosts.addAll(['p2', 'p5', 'p10', 'p15']))
    expect(topOf('p11')).toBe(before)
  })

  it('leaves the page alone at its top', () => {
    render(<Page />)
    act(() => removedPosts.add('p0'))
    expect(scroller.scrollTop).toBe(0)
  })

  it('leaves the page alone when every post that goes was below the top of the screen', () => {
    above = 400
    render(<Page />)
    scroller.scrollTop = 250 // still showing the end of the header, then p0
    act(() => removedPosts.addAll(['p0', 'p3']))
    expect(scroller.scrollTop).toBe(250)
  })

  it('leaves the window alone when it is not the reader\'s page', () => {
    render(<Page enabled={false} />)
    scroller.scrollTop = 1050
    act(() => removedPosts.add('p2'))
    expect(scroller.scrollTop).toBe(1050)
  })
})

it('does nothing where the browser does it', () => {
  vi.stubGlobal('CSS', { supports: () => true })
  render(<Page />)
  scroller.scrollTop = 1050
  act(() => removedPosts.add('p2'))
  expect(scroller.scrollTop).toBe(1050)
})

it('the rail beside the feed is opted out of scroll anchoring', () => {
  const css = readFileSync(resolve(__dirname, 'NavRail.module.css'), 'utf8')
  expect(css).toMatch(/\.rail \{[^}]*overflow-anchor: none;/)
})
