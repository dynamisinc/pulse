/**
 * `usePressRegion`: desk arrivals are never dropped as repeats, and the region survives an
 * element appearing before it.
 */
import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HOLD_MS } from '@/features/channels/primitives/announcer/LiveRegionAnnouncer'
import { DeskSinkContext, type DeskSink } from '../approval/deskAnnounce'
import { usePressRegion } from './usePressRegion'

const DESK = '1 new release to approve'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

const region = () => screen.getByTestId('live-region-announcer')

/** A page with an element that only one of its two branches can put before the region. */
function Page({ branch, note = false }: { readonly branch: 'a' | 'b', readonly note?: boolean }) {
  const { region: said } = usePressRegion()
  if (branch === 'a') return <>{said}</>
  return (
    <>
      {note && <p>A note</p>}
      {said}
    </>
  )
}

describe('usePressRegion', () => {
  it('says each desk arrival, though the words are the same as the last', () => {
    let sink: DeskSink | null = null
    render(
      <DeskSinkContext.Provider
        value={next => { if (typeof next !== 'function') sink = next }}
      >
        <Page branch="a" />
      </DeskSinkContext.Provider>,
    )
    const arrive = () => act(() => (sink as DeskSink | null)?.announce(DESK))
    arrive()
    const first = region().textContent
    arrive()
    act(() => { vi.advanceTimersByTime(HOLD_MS) })
    expect(region().textContent?.trim()).toBe(DESK)
    expect(region().textContent).not.toBe(first)
  })

  it('keeps the same region node when an element appears before it', () => {
    const view = render(<Page branch="a" />)
    const node = region()
    view.rerender(<Page branch="b" note />)
    expect(screen.getByText('A note')).toBeTruthy()
    expect(region()).toBe(node)
  })
})
