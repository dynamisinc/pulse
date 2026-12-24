/**
 * Story 09 (#773): the Top Stories module against its ACs, over the real content
 * hooks, the real layout (subset harness) and a fake hub connection.
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { AxiosResponse } from 'axios'
import { useExerciseContext } from '@/core/exerciseContext'
import { HubConnectionState } from '@/core/realtime/connection'
import { api } from '@/core/services/api'
import { seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import type { ChannelContentSummaryDto, ContentMediaDto } from '@/features/channels'
import {
  FakeConnection,
  manualFrames,
  retractedFrame,
  revisedFrame,
  summary,
} from '@/features/channels/data/dataTestUtils'
import { renderPortalSubset } from '../../layout/testing'
import type { PortalModuleProps } from '../../layout'
import { topStoriesRegistration } from './register'
import { TopStoriesModule } from './TopStoriesModule'

vi.mock('@/core/exerciseContext', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/exerciseContext')>()
  return { ...actual, useExerciseContext: vi.fn() }
})

const connection = new FakeConnection()
const frames = manualFrames()
const stream = { connection, scheduleFrame: frames.scheduleFrame }

function Injected(props: PortalModuleProps) {
  return <TopStoriesModule {...props} stream={stream} />
}

/** What the fake server's featured list currently answers. */
let server: ChannelContentSummaryDto[] = []
let get: Mock

function story(n: number, overrides: Partial<ChannelContentSummaryDto> = {}) {
  return summary({ id: `s${n}`, headline: `Story ${n}`, ...overrides })
}

const image: ContentMediaDto = {
  id: 'm1', kind: 'image', role: 'hero', url: '/media/a.jpg', posterUrl: null,
  contentType: 'image/jpeg', width: 800, height: 800, durationSec: null,
  alt: 'Flooded street', caption: 'A caption',
}

const render = () => renderPortalSubset(['topStories'], {
  registrations: [{ ...topStoriesRegistration, Component: Injected }],
})

const scrollTo = (y: number) => act(() => {
  Object.defineProperty(window, 'scrollY', { value: y, configurable: true })
  window.dispatchEvent(new Event('scroll'))
})

const headlines = () => screen.queryAllByRole('heading', { level: 3 }).map(h => h.textContent)

async function emit(event: string, payload: unknown) {
  act(() => connection.emit(event, payload))
  await act(async () => frames.tick())
}

async function publish(item: ChannelContentSummaryDto) {
  server = [item, ...server].slice(0, 7)
  const reads = get.mock.calls.length
  await emit('ContentPublished', item)
  // A featured list is revalidated (throttled), never merged by hand.
  await waitFor(() => expect(get.mock.calls.length).toBeGreaterThan(reads), { timeout: 4000 })
  await act(async () => {})
}

beforeEach(() => {
  ;(useExerciseContext as Mock).mockReturnValue({ exerciseId: 'ex-1', timeZone: 'America/Chicago' })
  server = [1, 2, 3].map(n => story(n))
  get = vi.spyOn(api, 'get').mockImplementation(
    async () => ({ data: { items: server, nextCursor: null } }) as AxiosResponse,
  ) as unknown as Mock
  window.scrollTo = vi.fn()
  // jsdom has no `CSS` global; browsers do.
  vi.stubGlobal('CSS', { escape: (value: string) => value })
  Object.defineProperty(window, 'scrollY', { value: 0, configurable: true })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

async function ready() {
  await screen.findByTestId('top-stories-lead')
}

describe('Top Stories: composition, fallback, links', () => {
  it('asks the news channel for seven featured items and names no exercise', async () => {
    render()
    await ready()
    const [url, config] = get.mock.calls[0] as [string, { params?: Record<string, unknown> }]
    expect(url).toBe('/channels/news/content')
    expect(config.params).toMatchObject({ featured: true, limit: 7 })
    expect(JSON.stringify([url, config.params])).not.toMatch(/exercise|ex-1/i)
  })

  it('draws the first item as lead and the next six as cards, in the server order', async () => {
    // Deliberately not in recency order: the client never re-sorts.
    server = [5, 2, 9, 1, 7, 3, 4, 8].map(n => story(n, {
      dek: `Dek ${n}`,
      kicker: n === 5 ? 'Road closures' : null,
      publishedScenarioTime: `2026-12-02T1${n % 10}:00:00Z`,
    }))
    render()
    await ready()

    const lead = screen.getByTestId('top-stories-lead')
    expect(within(lead).getByRole('heading', { level: 3 })).toHaveTextContent('Story 5')
    expect(within(lead).getByText('Dek 5')).toBeInTheDocument()
    expect(within(lead).getByText('Road closures')).toBeInTheDocument()
    const cards = screen.getAllByTestId('top-stories-card')
    expect(cards).toHaveLength(6)
    expect(headlines()).toEqual([5, 2, 9, 1, 7, 3, 4].map(n => `Story ${n}`))
    for (const card of cards) {
      expect(within(card).getByText('Newsline 7')).toBeInTheDocument()
      expect(within(card).getByTestId('scenario-dateline')).toBeInTheDocument()
      expect(within(card).queryByText(/^Dek/)).not.toBeInTheDocument()
    }
  })

  it('links each story to its permalink and reports the click with the content id', async () => {
    const view = render()
    await ready()
    const link = screen.getByRole('link', { name: 'Story 2' })
    expect(link).toHaveAttribute('href', server[1]?.permalink)
    fireEvent.click(link)
    expect(view.clicks).toEqual([{ moduleId: 'topStories', target: { contentId: 's2' } }])
  })

  it('never renders an off-host link: such a list is refused and the module hides', async () => {
    server = [story(1, { permalink: 'https://elsewhere.example/x' })]
    render()
    await waitFor(() => expect(screen.queryByText('Top Stories')).not.toBeInTheDocument())
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })

  it('adds no label of its own and shows authored text untouched', async () => {
    server = [story(1, { featured: true, kicker: 'County update', dek: 'Plain dek' }), story(2)]
    const { container } = render()
    await ready()
    expect(screen.getByText('County update')).toBeInTheDocument()
    expect(container.textContent).not.toMatch(/breaking|emergency|featured|sponsored/i)
  })
})

describe('Top Stories: media, watermark, scenario time', () => {
  it('reserves the EXERCISE chip on the lead only, keeps authored alt, crops 16:9', async () => {
    server = [story(1, { hero: image }), story(2, { hero: { ...image, id: 'm2' } })]
    render()
    await ready()
    const lead = screen.getByTestId('top-stories-lead')
    expect(within(lead).getByTestId('watermark-slot')).toBeInTheDocument()
    const img = within(lead).getByRole('img', { name: 'Flooded street' })
    expect(Number(img.parentElement?.style.aspectRatio.split('/')[0])).toBeCloseTo(16 / 9, 2)
    expect(screen.queryByText('A caption')).not.toBeInTheDocument()
    expect(within(screen.getByTestId('top-stories-card')).queryByTestId('watermark-slot'))
      .not.toBeInTheDocument()
  })

  it('shows a video hero as its poster picture, never a player', async () => {
    server = [story(1, {
      hero: { ...image, kind: 'video', url: '/media/a.mp4', posterUrl: '/media/p.jpg' },
    })]
    const { container } = render()
    await ready()
    expect(screen.getByRole('img', { name: 'Flooded street' })).toHaveAttribute('src', '/media/p.jpg')
    expect(container.querySelector('video')).toBeNull()
  })

  it('draws every time as a scenario-time <time> element', async () => {
    const { container } = render()
    await ready()
    const times = [...container.querySelectorAll('time')]
    expect(times.map(t => t.getAttribute('dateTime'))).toEqual(server.map(s => s.publishedScenarioTime))
  })
})

describe('Top Stories: live updates', () => {
  it('applies a new story at once while the reader is at the top', async () => {
    render()
    await ready()
    await publish(story(10))
    await waitFor(() => expect(headlines()[0]).toBe('Story 10'))
    expect(screen.queryByTestId('top-stories-new')).not.toBeInTheDocument()
  })

  it('holds new stories from a scrolled reader, then applies them on activation', async () => {
    server = [1, 2, 3, 4, 5, 6, 7].map(n => story(n))
    const view = render()
    await ready()
    scrollTo(600)
    await publish(story(10))

    const button = await screen.findByTestId('top-stories-new')
    expect(button).toHaveTextContent('1 new story')
    // The lead and the cards have not moved; the one the server pushed out of its seven left.
    expect(headlines()).toEqual([1, 2, 3, 4, 5, 6].map(n => `Story ${n}`))
    await waitFor(() => expect(screen.getByTestId('live-region-announcer'))
      .toHaveTextContent('1 new story'))
    expect(screen.getByTestId('live-region-announcer')).toHaveAttribute('aria-live', 'polite')

    fireEvent.click(button)
    expect(headlines()).toEqual([10, 1, 2, 3, 4, 5, 6].map(n => `Story ${n}`))
    expect(screen.queryByTestId('top-stories-new')).not.toBeInTheDocument()
    expect(window.scrollTo).toHaveBeenCalledWith({ top: 0 })
    expect(screen.getByRole('heading', { name: 'Story 10' })).toHaveFocus()
    expect(view.clicks).toEqual([{ moduleId: 'topStories', target: undefined }])
  })

  it('applies held stories when the reader scrolls back to the top', async () => {
    render()
    await ready()
    scrollTo(600)
    await publish(story(10))
    expect(headlines()[0]).toBe('Story 1')
    scrollTo(0)
    expect(headlines()[0]).toBe('Story 10')
  })

  it('removes a retracted story at once from a held list', async () => {
    server = [1, 2, 3, 4, 5, 6, 7].map(n => story(n))
    render()
    await ready()
    scrollTo(600)
    const second = server[1] as ChannelContentSummaryDto
    await publish(story(10))

    server = server.filter(s => s.id !== second.id)
    await emit('ContentRetracted', retractedFrame(second))
    expect(headlines()).toEqual([1, 3, 4, 5, 6].map(n => `Story ${n}`))
  })

  it('revises a held story in place', async () => {
    server = [1, 2, 3, 4, 5, 6, 7].map(n => story(n))
    render()
    await ready()
    scrollTo(600)
    const lead = server[0] as ChannelContentSummaryDto
    await publish(story(10))
    server = server.map(s => s.id === lead.id ? { ...s, headline: 'One, revised' } : s)
    await emit('ContentRevised', revisedFrame(lead, { headline: 'One, revised' }))
    const revised = ['One, revised', ...[2, 3, 4, 5, 6].map(n => `Story ${n}`)]
    await waitFor(() => expect(headlines()).toEqual(revised))
  })
})

describe('Top Stories: what counts as new', () => {
  const seven = () => [1, 2, 3, 4, 5, 6, 7].map(n => story(n))
  const reconnect = () => {
    act(() => connection.setState(HubConnectionState.Reconnecting))
    act(() => connection.setState(HubConnectionState.Connected))
  }

  it('never claims a backfilled row as a new story', async () => {
    server = seven()
    render()
    await ready()
    scrollTo(600)
    const second = server[1] as ChannelContentSummaryDto
    // An older story backfills the seventh place.
    server = [...server.filter(s => s.id !== second.id), story(20)]
    await emit('ContentRetracted', retractedFrame(second))
    const reads = get.mock.calls.length
    reconnect()
    await waitFor(() => expect(get.mock.calls.length).toBeGreaterThan(reads), { timeout: 4000 })
    await act(async () => {})

    // A reconnect converges to the server list, backfill included.
    await waitFor(() => expect(headlines()).toContain('Story 20'), { timeout: 4000 })
    expect(screen.queryByTestId('top-stories-new')).not.toBeInTheDocument()
    expect(screen.getByTestId('live-region-announcer')).toBeEmptyDOMElement()
  })

  it('counts only the published story, and applies the backfill with it', async () => {
    server = seven()
    render()
    await ready()
    scrollTo(600)
    server = [...server.slice(0, 6), story(20)]
    await publish(story(10))
    expect(await screen.findByTestId('top-stories-new')).toHaveTextContent('1 new story')
    fireEvent.click(screen.getByTestId('top-stories-new'))
    expect(headlines()[0]).toBe('Story 10')
  })

  it('keeps a retracted story hidden on revise, and shows no stale copy on restore', async () => {
    server = seven()
    render()
    await ready()
    scrollTo(600)
    const second = server[1] as ChannelContentSummaryDto
    const all = server
    server = all.filter(s => s.id !== second.id)
    await emit('ContentRetracted', retractedFrame(second))
    await emit('ContentRevised', revisedFrame(second, { headline: 'Two, revised' }))
    expect(screen.queryByText(/Story 2|Two, revised/)).not.toBeInTheDocument()

    // The restore's read is held in flight: the old held copy must not come back meanwhile.
    let land: () => void = () => {}
    const restored = { ...second, headline: 'Two, restored' }
    get.mockImplementationOnce(() => new Promise(resolve => {
      land = () => resolve({
        data: { items: all.map(s => s.id === second.id ? restored : s), nextCursor: null },
      } as AxiosResponse)
    }))
    const reads = get.mock.calls.length
    await emit('ContentPublished', restored)
    expect(screen.queryByText(/Story 2|Two, restored/)).not.toBeInTheDocument()
    await waitFor(() => expect(get.mock.calls.length).toBeGreaterThan(reads), { timeout: 4000 })
    expect(screen.queryByText(/Story 2|Two, restored/)).not.toBeInTheDocument()

    await act(async () => land())
    fireEvent.click(await screen.findByTestId('top-stories-new'))
    expect(headlines()[1]).toBe('Two, restored')
  })

  it('announces once for two publishes inside the 5 s window', async () => {
    vi.useFakeTimers()
    const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
    const send = async (item: ChannelContentSummaryDto) => {
      server = [item, ...server].slice(0, 7)
      await emit('ContentPublished', item)
    }
    render()
    await advance(10)
    scrollTo(600)
    const region = screen.getByTestId('live-region-announcer')
    const spoken: string[] = []
    const observer = new MutationObserver(() => spoken.push(region.textContent?.trim() ?? ''))
    observer.observe(region, { childList: true, characterData: true, subtree: true })

    await send(story(10))
    await advance(100)
    await send(story(11))
    await advance(3000) // past the list's refetch throttle, inside the announce window
    expect(screen.getByTestId('top-stories-new')).toHaveTextContent('2 new stories')
    expect(spoken).toEqual(['1 new story'])

    await advance(5000) // the window closes: what arrived during it is said once
    expect(spoken).toHaveLength(2)
    observer.disconnect()
  })
})

describe('Top Stories: rows the server no longer lists', () => {
  const seven = () => [1, 2, 3, 4, 5, 6, 7].map(n => story(n))
  const refetch = async () => {
    const reads = get.mock.calls.length
    // Any publish revalidates a featured list; this one never makes the server's list.
    await emit('ContentPublished', story(90))
    await waitFor(() => expect(get.mock.calls.length).toBeGreaterThan(reads), { timeout: 4000 })
    await act(async () => {})
  }

  it('drops the card a new story pushes out, without moving the ones above it', async () => {
    server = seven()
    render()
    await ready()
    scrollTo(600)
    await publish(story(10))
    expect(headlines()).toEqual([1, 2, 3, 4, 5, 6].map(n => `Story ${n}`))
  })

  it('drops a row when the list shrinks', async () => {
    server = seven()
    render()
    await ready()
    scrollTo(600)
    server = server.filter(s => s.id !== 's3')
    await refetch()
    await waitFor(() => expect(headlines()).toEqual([1, 2, 4, 5, 6, 7].map(n => `Story ${n}`)))
  })

  it('drops every row when the server returns none', async () => {
    server = seven()
    render()
    await ready()
    scrollTo(600)
    server = []
    await refetch()
    await waitFor(() => expect(screen.queryByText('Top Stories')).not.toBeInTheDocument())
  })

})

describe('Top Stories: after a stream gap', () => {
  const seven = () => [1, 2, 3, 4, 5, 6, 7].map(n => story(n))
  const titles = (...ns: number[]) => ns.map(n => `Story ${n}`)
  const listOf = (items: ChannelContentSummaryDto[]) =>
    ({ data: { items, nextCursor: null } }) as AxiosResponse
  const drop = () => act(() => connection.setState(HubConnectionState.Reconnecting))
  const reconnect = () => act(() => connection.setState(HubConnectionState.Connected))
  /** The next read, held until `land` is called. */
  function heldRead() {
    let land: (items: ChannelContentSummaryDto[]) => void = () => {}
    get.mockImplementationOnce(() => new Promise(resolve => {
      land = items => resolve(listOf(items))
    }))
    return (items: ChannelContentSummaryDto[]) => act(async () => land(items))
  }
  /** Scrolled, with `Story 10` held and `Story 7` gone from the server's seven. */
  async function heldWithPushedOut() {
    server = seven()
    render()
    await ready()
    scrollTo(600)
    await publish(story(10))
    expect(headlines()).toEqual(titles(1, 2, 3, 4, 5, 6))
  }

  it('drops a story retracted before the first connect (scrolled at mount)', async () => {
    connection.state = HubConnectionState.Connecting
    Object.defineProperty(window, 'scrollY', { value: 600, configurable: true })
    const first = heldRead()
    server = [1, 3, 4, 5, 6, 7, 20].map(n => story(n))
    render()
    await waitFor(() => expect(get).toHaveBeenCalled())
    reconnect() // while read 1 is still in flight
    await first(seven())
    await waitFor(() => expect(headlines()).toContain('Story 20'), { timeout: 4000 })
    expect(headlines()).toEqual(titles(1, 3, 4, 5, 6, 7, 20))
  })

  it('converges to the server list, without a row retracted in the gap', async () => {
    await heldWithPushedOut()
    drop()
    server = server.filter(s => s.id !== 's2').concat(story(7))
    reconnect()
    const converged = titles(10, 1, 3, 4, 5, 6, 7)
    await waitFor(() => expect(headlines()).toEqual(converged), { timeout: 4000 })
  })

  it('withholds the list (module hidden) when the read after a resync fails', async () => {
    await heldWithPushedOut()
    drop()
    get.mockImplementation(async () => { throw new Error('down') })
    const reads = get.mock.calls.length
    reconnect()
    await waitFor(() => expect(get.mock.calls.length).toBeGreaterThan(reads), { timeout: 4000 })
    // A failed read after a stream gap WITHHOLDS the cached list (a story retracted in the gap
    // may be in it), so the module is in its error state and the frame hides it: no headline.
    await waitFor(() => expect(headlines()).toEqual([]), { timeout: 4000 })
    expect(screen.queryByRole('heading', { level: 2 })).not.toBeInTheDocument()
  })

  it('comes back by itself after a failed resync: no publish, no remount', async () => {
    render()
    await ready()
    drop()
    const answer = get.getMockImplementation() as () => Promise<AxiosResponse>
    get.mockImplementation(async () => { throw new Error('down') })
    reconnect()
    await waitFor(() => expect(headlines()).toEqual([]), { timeout: 4000 })
    get.mockImplementation(answer)
    await waitFor(() => expect(headlines()).toEqual(titles(1, 2, 3)), { timeout: 6000 })
  }, 15_000)

  it('holds again on the next publish, from the converged list', async () => {
    await heldWithPushedOut()
    drop()
    reconnect()
    await waitFor(() => expect(headlines()[0]).toBe('Story 10'), { timeout: 4000 })

    await publish(story(11))
    expect(await screen.findByTestId('top-stories-new')).toHaveTextContent('1 new story')
    expect(headlines()).toEqual(titles(10, 1, 2, 3, 4, 5))
    await publish(story(12))
    await waitFor(() => expect(screen.getByTestId('top-stories-new'))
      .toHaveTextContent('2 new stories'))
    expect(headlines()).toEqual(titles(10, 1, 2, 3, 4))
  })

  it('keeps no retracted row when a restore arrives before the post-resync read', async () => {
    server = seven()
    render()
    await ready()
    scrollTo(600)
    drop()
    // In the gap, frames missed: Story 2 and Story 7 retracted, Story 20 published.
    const inFlight = heldRead()
    reconnect()
    // Story 2 is restored (a publish frame) before the post-resync read lands.
    const restored = story(2)
    server = [20, 1, 2, 3, 4, 5, 6].map(n => story(n))
    const reads = get.mock.calls.length
    await emit('ContentPublished', restored)
    await inFlight(seven()) // the read that was in flight answers with pre-gap rows
    await waitFor(() => expect(get.mock.calls.length).toBeGreaterThan(reads), { timeout: 4000 })
    await act(async () => {})
    await waitFor(() => expect(headlines()).not.toContain('Story 7'), { timeout: 4000 })
  })

  it('keeps no retracted row when a publish arrives before the post-resync read', async () => {
    server = seven()
    render()
    await ready()
    scrollTo(600)
    drop()
    const stale = heldRead()
    reconnect()
    const item = story(10)
    server = [item, ...server.filter(s => s.id !== 's2')]
    await emit('ContentPublished', item) // the cache is still the pre-gap list
    await stale(seven()) // the read that was in flight answers with pre-gap rows
    await waitFor(() => expect(screen.queryByTestId('top-stories-new')).toBeInTheDocument(), {
      timeout: 4000,
    })
    expect(headlines()).not.toContain('Story 2')
  })
})

describe('Top Stories: focus', () => {
  /** Every focus landing on a level-3 heading, with the text it had at that moment. */
  function recordHeadingFocus() {
    const landed: string[] = []
    const listener = (event: FocusEvent) => {
      const target = event.target as HTMLElement
      if (target.tagName === 'H3') landed.push(target.textContent ?? '')
    }
    document.addEventListener('focusin', listener)
    return { landed, stop: () => document.removeEventListener('focusin', listener) }
  }

  async function held() {
    server = [1, 2, 3].map(n => story(n))
    render()
    await ready()
    scrollTo(600)
    const item = story(10)
    await publish(item)
    const pill = await screen.findByTestId('top-stories-new')
    return { item, pill }
  }

  it('lands on the lead only once it reads as the new story', async () => {
    const { pill } = await held()
    const focus = recordHeadingFocus()
    pill.focus()
    fireEvent.click(pill)
    focus.stop()
    expect(focus.landed).toEqual(['Story 10'])
  })

  it('moves to the lead when the focused pill goes because its story was retracted', async () => {
    const { item, pill } = await held()
    pill.focus()
    server = server.filter(s => s.id !== item.id)
    await emit('ContentRetracted', retractedFrame(item))
    expect(screen.queryByTestId('top-stories-new')).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Story 1' })).toHaveFocus()
  })

  it('moves to the lead when the focused pill goes because the reader reached the top', async () => {
    const { pill } = await held()
    pill.focus()
    scrollTo(0)
    expect(screen.getByRole('heading', { name: 'Story 10' })).toHaveFocus()
  })

  it('focuses without scrolling after activation', async () => {
    const { pill } = await held()
    pill.focus()
    const focus = vi.spyOn(HTMLElement.prototype, 'focus')
    fireEvent.click(pill)
    expect(focus.mock.calls).toEqual([[{ preventScroll: true }]])
  })

  const link = (n: number) => screen.getByRole('link', { name: `Story ${n}` })
  /** jsdom has no focus-visible heuristic, so the test says how the reader got there. */
  function focusVisible(visible: boolean) {
    const matches = Element.prototype.matches
    vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, selector) {
      return selector === ':focus-visible' ? visible : matches.call(this, selector)
    })
  }

  async function heldCards(count: number) {
    server = Array.from({ length: count }, (_, index) => story(index + 1))
    render()
    await ready()
    scrollTo(600)
  }

  const retract = async (n: number) => {
    const gone = server.find(s => s.id === `s${n}`) as ChannelContentSummaryDto
    server = server.filter(s => s.id !== gone.id)
    await emit('ContentRetracted', retractedFrame(gone))
  }

  it('moves to the next card, scrolling it into view for a keyboard reader', async () => {
    await heldCards(7)
    focusVisible(true)
    link(3).focus()
    const focus = vi.spyOn(HTMLElement.prototype, 'focus')
    await retract(3)
    expect(link(4)).toHaveFocus()
    expect(focus.mock.calls).toEqual([[{ preventScroll: false }]])
  })

  it('moves to the previous card when the last one is pushed out, keeping the hold', async () => {
    await heldCards(7)
    focusVisible(true)
    link(7).focus()
    await publish(story(10))
    expect(link(6)).toHaveFocus()
    expect(screen.getByTestId('top-stories-new')).toHaveTextContent('1 new story')
    expect(headlines()[0]).toBe('Story 1')
  })

  it('moves to the module heading when no other card is left', async () => {
    await heldCards(2)
    link(2).focus()
    await retract(2)
    expect(screen.getByRole('heading', { level: 2 })).toHaveFocus()
  })

  it('does not scroll when the lost focus was not visible (a mouse reader)', async () => {
    await heldCards(7)
    focusVisible(false)
    link(3).focus()
    const focus = vi.spyOn(HTMLElement.prototype, 'focus')
    await retract(3)
    expect(link(4)).toHaveFocus()
    expect(focus.mock.calls).toEqual([[{ preventScroll: true }]])
  })

  it('takes no focus when the card that leaves did not have it', async () => {
    await heldCards(7)
    await retract(3)
    expect(document.body).toHaveFocus()
  })

  it('leaves focus on a card that stays', async () => {
    server = [1, 2, 3, 4, 5, 6, 7].map(n => story(n))
    render()
    await ready()
    scrollTo(600)
    const link = screen.getByRole('link', { name: 'Story 3' })
    link.focus()
    await publish(story(10))
    expect(link).toHaveFocus()
  })

  it('scrolls the lead into view when a focused pill goes on its own', async () => {
    const { item, pill } = await held()
    pill.focus()
    const focus = vi.spyOn(HTMLElement.prototype, 'focus')
    server = server.filter(s => s.id !== item.id)
    await emit('ContentRetracted', retractedFrame(item))
    expect(focus.mock.calls.at(-1)).toEqual([{ preventScroll: false }])
  })

  it('moves to the module heading when there is no lead to take focus', async () => {
    const { pill } = await held()
    pill.focus()
    get.mockImplementation(() => new Promise(() => {}))
    ;(useExerciseContext as Mock).mockReturnValue({ exerciseId: 'ex-2', timeZone: 'America/Chicago' })
    await emit('ContentPublished', story(11))
    await waitFor(() => expect(screen.getByRole('heading', { level: 2 })).toHaveFocus())
  })

  it('leaves focus alone when an unfocused pill goes', async () => {
    await held()
    scrollTo(0)
    expect(document.body).toHaveFocus()
  })
})

describe('Top Stories: states and accessibility', () => {
  it('shows the frame skeleton while loading', () => {
    get.mockImplementation(() => new Promise(() => {}))
    render()
    expect(screen.getByTestId('module-loading')).toBeInTheDocument()
  })

  it.each([
    ['there are no stories', async () => ({ data: { items: [], nextCursor: null } }) as AxiosResponse],
    ['the read fails', async (): Promise<AxiosResponse> => { throw new Error('down') }],
  ])('hides entirely when %s', async (_name, impl) => {
    get.mockImplementation(impl)
    render()
    await waitFor(() => expect(screen.queryByText('Top Stories')).not.toBeInTheDocument())
  })

  it('hides when the last story is retracted', async () => {
    server = [story(1)]
    render()
    await ready()
    const only = server[0] as ChannelContentSummaryDto
    server = []
    await emit('ContentRetracted', retractedFrame(only))
    expect(screen.queryByText('Top Stories')).not.toBeInTheDocument()
  })

  it('has real headings and is axe clean, with the new-stories button showing', async () => {
    server = [story(1, { hero: image, dek: 'Dek' }), story(2, { hero: { ...image, id: 'm2' } })]
    const { container } = render()
    await ready()
    scrollTo(600)
    await publish(story(10))
    await screen.findByTestId('top-stories-new')
    expect(screen.getByRole('heading', { level: 2, name: 'Top Stories' })).toBeInTheDocument()
    expect(await seriousAxeViolations(container)).toEqual([])
  })
})
