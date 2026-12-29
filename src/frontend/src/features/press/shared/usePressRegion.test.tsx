/**
 * `usePressRegion`: desk arrivals are never dropped as repeats, the page's own sentences are not
 * said twice, and the hook's contract keeps the region when an element appears before it.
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

const UPDATED = 'Release updated.'

/** Hands the hook's `announce` to the test. */
function Sentences({ say, expose }: {
  readonly say?: string
  readonly expose: (announce: (text: string) => void) => void
}) {
  const { announce, region: said } = usePressRegion({ say })
  expose(announce)
  return said
}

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
  it('does not say an announced sentence again while it is still shown', () => {
    let announce: (text: string) => void = () => {}
    render(<Sentences expose={next => { announce = next }} />)
    act(() => announce(UPDATED))
    act(() => announce(UPDATED))
    act(() => { vi.advanceTimersByTime(HOLD_MS) })
    // A second saying would differ by a trailing no-break space.
    expect(region().textContent).toBe(UPDATED)
  })

  it('does not repeat, as the page\'s state, a sentence still shown', () => {
    let announce: (text: string) => void = () => {}
    const expose = (next: (text: string) => void) => { announce = next }
    const view = render(<Sentences expose={expose} />)
    act(() => announce(UPDATED))
    view.rerender(<Sentences say={UPDATED} expose={expose} />)
    act(() => { vi.advanceTimersByTime(HOLD_MS) })
    expect(region().textContent).toBe(UPDATED)
  })

  it('says each desk arrival, though the words are the same as the last', () => {
    const desk: { sink: DeskSink | null } = { sink: null }
    render(
      <DeskSinkContext.Provider
        value={next => { if (typeof next !== 'function') desk.sink = next }}
      >
        <Page branch="a" />
      </DeskSinkContext.Provider>,
    )
    const arrive = () => act(() => desk.sink?.announce(DESK))
    arrive()
    const first = region().textContent
    arrive()
    act(() => { vi.advanceTimersByTime(HOLD_MS) })
    expect(region().textContent?.trim()).toBe(DESK)
    expect(region().textContent).not.toBe(first)
  })

  it('contract: a future page that puts an element before the region keeps its node', () => {
    const view = render(<Page branch="a" />)
    const node = region()
    view.rerender(<Page branch="b" note />)
    expect(screen.getByText('A note')).toBeTruthy()
    expect(region()).toBe(node)
  })
})
