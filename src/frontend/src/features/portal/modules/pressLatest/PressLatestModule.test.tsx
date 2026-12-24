/**
 * Story 11 (#775): the Press Room latest module against its ACs, over the real
 * content hooks, the real layout (subset harness) and a fake hub connection.
 */
import { StrictMode } from 'react'
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { focusManager } from '@tanstack/react-query'
import type { AxiosResponse } from 'axios'
import { useExerciseContext } from '@/core/exerciseContext'
import { HubConnectionState } from '@/core/realtime/connection'
import { api } from '@/core/services/api'
import { seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import type { ChannelContentSummaryDto, ChannelId } from '@/features/channels'
import type { PortalModuleId } from '../../contract'
import {
  FakeConnection,
  axiosError,
  retractedFrame,
  revisedFrame,
  summary,
} from '@/features/channels/data/dataTestUtils'
import { MOCK_EMBARGOED_RELEASE_AUTHOR } from '@/features/press/mocks'
import { renderPortalSubset } from '../../layout/testing'
import type { PortalModuleProps } from '../../layout'
import { pressLatestRegistration } from './register'
import { PressLatestModule } from './PressLatestModule'

vi.mock('@/core/exerciseContext', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/exerciseContext')>()
  return { ...actual, useExerciseContext: vi.fn() }
})

const connection = new FakeConnection()
const frames = steppedFrames()
const stream = { connection, scheduleFrame: frames.scheduleFrame }

function Injected(props: PortalModuleProps) {
  return <PressLatestModule {...props} stream={stream} />
}

/** `manualFrames` plus a way to run a single queued flush. */
function steppedFrames() {
  let queue: (() => void)[] = []
  return {
    scheduleFrame: (callback: () => void) => {
      queue.push(callback)
      return () => { queue = queue.filter(c => c !== callback) }
    },
    tickOne: () => { queue.shift()?.() },
    tick: () => {
      const run = queue
      queue = []
      for (const callback of run) callback()
    },
  }
}

function Strict(props: PortalModuleProps) {
  return (
    <StrictMode>
      <Injected {...props} />
    </StrictMode>
  )
}

/** What the fake server's press list currently answers. */
let server: ChannelContentSummaryDto[] = []
let get: Mock

function release(n: number, overrides: Partial<ChannelContentSummaryDto> = {}) {
  return summary({
    id: `r${n}`,
    channelId: 'press',
    kind: 'release',
    outlet: {
      id: `o${n}`, channelId: 'press', slug: `org-${n}`, name: `County Agency ${n}`,
      skinKey: 'wire-room',
    },
    permalink: `/press/org-${n}/release-${n}`,
    headline: `Release ${n}`,
    dek: `Dek ${n}`,
    ...overrides,
  })
}

const render = (enabledChannels?: readonly ChannelId[]) =>
  renderPortalSubset(['pressLatest'], {
    registrations: [{ ...pressLatestRegistration, Component: Injected }],
    enabledChannels,
  })

const headlines = () => screen.queryAllByRole('heading', { level: 3 }).map(h => h.textContent)
const names = (...ns: number[]) => ns.map(n => `Release ${n}`)
const list = () => screen.getByRole('list')

async function emit(event: string, payload: unknown) {
  act(() => connection.emit(event, payload))
  await act(async () => frames.tick())
}

async function publish(item: ChannelContentSummaryDto) {
  server = [item, ...server].slice(0, 5)
  await emit('ContentPublished', item)
}

async function ready() {
  await screen.findAllByTestId('press-latest-row')
}

/** jsdom's heuristic is not a browser's: every focus is a keyboard one unless a test says not. */
let keyboardFocus = true
const realMatches = Element.prototype.matches

beforeEach(() => {
  keyboardFocus = true
  vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, selector) {
    return selector === ':focus-visible' ? keyboardFocus : realMatches.call(this, selector)
  })
  ;(useExerciseContext as Mock).mockReturnValue({ exerciseId: 'ex-1', timeZone: 'America/Chicago' })
  server = [1, 2, 3].map(n => release(n, { publishedScenarioTime: `2026-12-02T1${9 - n}:00:00Z` }))
  get = vi.spyOn(api, 'get').mockImplementation(
    async () => ({ data: { items: server, nextCursor: null } }) as AxiosResponse,
  ) as unknown as Mock
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('Press latest: the list and its links', () => {
  it('asks the press channel for five and names no exercise', async () => {
    render()
    await ready()
    const [url, config] = get.mock.calls[0] as [string, { params?: Record<string, unknown> }]
    expect(url).toBe('/channels/press/content')
    expect(config.params).toEqual({ limit: 5 })
    expect(JSON.stringify([url, config.params])).not.toMatch(/exercise|ex-1/i)
  })

  it('shows up to five rows of organization, headline, dek and dateline, in server order', async () => {
    server = [7, 6, 5, 4, 3, 2].map(n => release(n))
    render()
    await ready()
    const rows = screen.getAllByTestId('press-latest-row')
    expect(rows).toHaveLength(5)
    expect(headlines()).toEqual(names(7, 6, 5, 4, 3))
    const first = within(rows[0] as HTMLElement)
    expect(first.getByText('County Agency 7')).toBeInTheDocument()
    expect(first.getByText('Dek 7')).toBeInTheDocument()
    expect(first.getByTestId('scenario-dateline').querySelector('time'))
      .toHaveAttribute('dateTime', server[0]?.publishedScenarioTime)
  })

  it('links a row to its permalink, reports the click, and links See all to /press', async () => {
    const view = render()
    await ready()
    expect(screen.getByRole('link', { name: 'Release 2' }))
      .toHaveAttribute('href', '/press/org-2/release-2')
    expect(screen.getByTestId('module-see-all')).toHaveAttribute('href', '/press')
    fireEvent.click(screen.getByRole('link', { name: 'Release 2' }))
    expect(view.clicks).toEqual([{ moduleId: 'pressLatest', target: { contentId: 'r2' } }])
  })

  it('draws text only, with no platform label', async () => {
    const { container } = render()
    await ready()
    expect(container.querySelector('img, video, picture')).toBeNull()
    expect(container.textContent).not.toMatch(/official|verified|breaking|sponsored/i)
  })

  it('never renders an off-host permalink: the list is refused and the module hides', async () => {
    server = [release(1, { permalink: '//elsewhere.example/x' })]
    render()
    await waitFor(() => expect(screen.queryByRole('heading')).not.toBeInTheDocument())
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })
})

describe('Press latest: never early, never after retraction', () => {
  /** The embargo fixture as a leaked summary row would carry it. */
  const embargoed = () => ({
    ...release(9, { headline: MOCK_EMBARGOED_RELEASE_AUTHOR.headline }),
    state: MOCK_EMBARGOED_RELEASE_AUTHOR.state,
    publishedScenarioTime: MOCK_EMBARGOED_RELEASE_AUTHOR.scheduledScenarioTime,
  }) as unknown as ChannelContentSummaryDto

  it('never renders a scheduled item: a list carrying one is rejected whole', async () => {
    expect(MOCK_EMBARGOED_RELEASE_AUTHOR.state).toBe('scheduled')
    server = [embargoed(), release(1)]
    const { container } = render()
    await waitFor(() => expect(screen.queryByRole('heading')).not.toBeInTheDocument())
    expect(container.textContent).not.toContain(MOCK_EMBARGOED_RELEASE_AUTHOR.headline)
  })

  it('drops a pushed frame that is not published', async () => {
    render()
    await ready()
    await emit('ContentPublished', embargoed())
    expect(headlines()).toEqual(names(1, 2, 3))
    expect(screen.queryByText(MOCK_EMBARGOED_RELEASE_AUTHOR.headline)).not.toBeInTheDocument()
  })

  it('removes a retracted release at once, even while the list is focused', async () => {
    render()
    await ready()
    act(() => screen.getByRole('link', { name: 'Release 1' }).focus())
    const second = server[1] as ChannelContentSummaryDto
    await emit('ContentRetracted', retractedFrame(second))
    expect(headlines()).toEqual(names(1, 3))
  })

  it('drops a retracted held row on the very first flush', async () => {
    render()
    await ready()
    fireEvent.pointerEnter(list())
    act(() => connection.emit('ContentRetracted', retractedFrame(release(2))))
    await act(async () => frames.tickOne())
    expect(headlines()).not.toContain('Release 2')
    await act(async () => frames.tick())
  })

  it('hides when the last release is retracted', async () => {
    server = [release(1)]
    render()
    await ready()
    await emit('ContentRetracted', retractedFrame(server[0] as ChannelContentSummaryDto))
    expect(screen.queryByRole('heading')).not.toBeInTheDocument()
  })

  it('shows the current headline after a revision, followed or held', async () => {
    server = [1, 2, 3, 4, 5].map(n => release(n, {
      publishedScenarioTime: `2026-12-02T1${9 - n}:00:00Z`,
    }))
    render()
    await ready()
    const first = server[0] as ChannelContentSummaryDto
    await emit('ContentRevised', revisedFrame(first, { headline: 'One, revised' }))
    // A revision is only a cache write: React Query notifies on the next macrotask.
    await waitFor(() => expect(headlines()[0]).toBe('One, revised'))

    fireEvent.pointerEnter(list())
    await publish(release(10, { publishedScenarioTime: '2026-12-02T20:00:00Z' }))
    // Under hold the pushed-out row 5 has gone; row 4 is revised in place.
    const fourth = server[4] as ChannelContentSummaryDto
    await emit('ContentRevised', revisedFrame(fourth, { headline: 'Four, revised' }))
    await waitFor(() => expect(headlines()[3]).toBe('Four, revised'))
  })
})

describe('Press latest: live', () => {
  const later = () => release(10, { publishedScenarioTime: '2026-12-02T20:00:00Z' })

  it('puts a published release at the top without a refresh', async () => {
    render()
    await ready()
    const reads = get.mock.calls.length
    await publish(later())
    expect(headlines()).toEqual(names(10, 1, 2, 3))
    expect(get.mock.calls.length).toBe(reads)
    expect(screen.getByTestId('live-region-announcer')).toHaveTextContent('1 new release')
    expect(screen.getByTestId('live-region-announcer')).toHaveAttribute('aria-live', 'polite')
  })

  it('holds the rows while a link has focus and applies on leaving', async () => {
    render()
    await ready()
    const link = screen.getByRole('link', { name: 'Release 1' })
    act(() => link.focus())
    await publish(later())
    expect(headlines()).toEqual(names(1, 2, 3))
    expect(link).toHaveFocus()
    // Moving between rows keeps the hold.
    act(() => screen.getByRole('link', { name: 'Release 2' }).focus())
    expect(headlines()).toEqual(names(1, 2, 3))
    act(() => (document.activeElement as HTMLElement).blur())
    expect(headlines()).toEqual(names(10, 1, 2, 3))
  })

  it('does not hold for focus that is not focus-visible (a Ctrl/Cmd-click)', async () => {
    render()
    await ready()
    const link = screen.getByRole('link', { name: 'Release 1' })
    keyboardFocus = false
    act(() => link.focus())
    await publish(later())
    expect(headlines()).toEqual(names(10, 1, 2, 3))
    expect(link).toHaveFocus()
  })

  const five = () => [1, 2, 3, 4, 5].map(n => release(n, {
    publishedScenarioTime: `2026-12-02T1${9 - n}:00:00Z`,
  }))
  const refetch = async () => {
    const reads = get.mock.calls.length
    await act(async () => {
      focusManager.setFocused(false)
      focusManager.setFocused(true)
    })
    await waitFor(() => expect(get.mock.calls.length).toBeGreaterThan(reads))
    await act(async () => {})
    focusManager.setFocused(undefined)
  }
  const region = () => screen.getByTestId('live-region-announcer')

  it('drops a held row the server no longer lists, with no frame', async () => {
    render()
    await ready()
    fireEvent.pointerEnter(list())
    server = server.filter(r => r.id !== 'r2')
    await refetch()
    await waitFor(() => expect(headlines()).toEqual(names(1, 3)))
  })

  it('drops the row a new release displaces and moves nothing above it', async () => {
    server = five()
    render()
    await ready()
    fireEvent.pointerEnter(list())
    await publish(later())
    expect(headlines()).toEqual(names(1, 2, 3, 4))
    expect(region()).toBeEmptyDOMElement()
    fireEvent.pointerLeave(list())
    expect(headlines()).toEqual(names(10, 1, 2, 3, 4))
    expect(region()).toHaveTextContent('1 new release')
  })

  it('treats a restore under hold as a new arrival, not the held copy', async () => {
    server = five()
    render()
    await ready()
    fireEvent.pointerEnter(list())
    const last = server[4] as ChannelContentSummaryDto
    await emit('ContentRetracted', retractedFrame(last))
    await emit('ContentPublished', { ...last, headline: 'Five, restored' })
    expect(headlines()).toEqual(names(1, 2, 3, 4))
    fireEvent.pointerLeave(list())
    expect(headlines()[4]).toBe('Five, restored')
    expect(region()).toHaveTextContent('1 new release')
  })

  it('never announces a backdated publish that a retraction later moves into the five', async () => {
    server = five()
    render()
    await ready()
    const old = release(9, { publishedScenarioTime: '2026-12-02T01:00:00Z' })
    await emit('ContentPublished', old)
    expect(headlines()).toEqual(names(1, 2, 3, 4, 5))
    await emit('ContentRetracted', retractedFrame(release(1)))
    expect(headlines()).toEqual(names(2, 3, 4, 5, 9))
    expect(region()).toBeEmptyDOMElement()
  })

  it('counts a publish whose frame is flushed one subscriber at a time', async () => {
    // StrictMode re-runs the effects: the subscription order must survive a resubscribe.
    renderPortalSubset(['pressLatest'], {
      registrations: [{ ...pressLatestRegistration, Component: Strict }],
    })
    await ready()
    act(() => connection.emit('ContentPublished', later()))
    // One subscriber at a time, with a render after each.
    await act(async () => frames.tickOne())
    await act(async () => frames.tickOne())
    await act(async () => frames.tickOne())
    expect(region()).toHaveTextContent('1 new release')
  })

  it('discards the hold on a resync and converges on the list', async () => {
    server = five()
    render()
    await ready()
    fireEvent.pointerEnter(list())
    server = [later(), ...server.filter(r => r.id !== 'r2')].slice(0, 5)
    act(() => connection.setState(HubConnectionState.Reconnecting))
    act(() => connection.setState(HubConnectionState.Connected))
    await waitFor(() => expect(headlines()).toEqual(names(10, 1, 3, 4, 5)), { timeout: 4000 })
    expect(region()).toBeEmptyDOMElement()
  })

  it('does not show a row the read after a first connect omits', async () => {
    act(() => connection.setState(HubConnectionState.Connecting))
    let answer: () => void = () => {}
    const first = server
    get.mockImplementationOnce(() => new Promise(resolve => {
      answer = () => resolve({ data: { items: first, nextCursor: null } })
    }))
    render()
    act(() => connection.setState(HubConnectionState.Connected))
    server = first.filter(r => r.id !== 'r2')
    await act(async () => answer())
    await waitFor(() => expect(headlines()).toEqual(names(1, 3)), { timeout: 4000 })
  })

  it.each([
    ['the next row', 2, [], 'Release 3'],
    ['the previous row when it was last', 3, [], 'Release 2'],
    ['the module heading when no old row is left', 1, [2, 3], 'Press Releases'],
  ])('moves focus from a retracted row to %s', async (_name, lost, alsoGone, target) => {
    render()
    await ready()
    act(() => screen.getByRole('link', { name: `Release ${lost}` }).focus())
    if (alsoGone.length > 0) await publish(later())
    for (const n of [...alsoGone, lost]) {
      await emit('ContentRetracted', retractedFrame(release(n)))
    }
    // The element itself: `body` would satisfy a text match.
    const role = target === 'Press Releases' ? 'heading' : 'link'
    expect(screen.getByRole(role, { name: target })).toHaveFocus()
  })

  it('keeps holding for a keyboard reader moved to a neighbour', async () => {
    render()
    await ready()
    act(() => screen.getByRole('link', { name: 'Release 2' }).focus())
    await emit('ContentRetracted', retractedFrame(release(2)))
    await publish(later())
    expect(headlines()).toEqual(names(1, 3))
    act(() => (document.activeElement as HTMLElement).blur())
    expect(headlines()).toEqual(names(10, 1, 3))
  })

  it('moves focus past the module when the last row is retracted and it hides', async () => {
    server = [release(1)]
    renderPortalSubset(['pressLatest', 'weather'], {
      registrations: [{ ...pressLatestRegistration, Component: Injected }],
    })
    await ready()
    act(() => screen.getByRole('link', { name: 'Release 1' }).focus())
    await emit('ContentRetracted', retractedFrame(release(1)))
    expect(screen.queryByRole('heading', { name: 'Press Releases' })).not.toBeInTheDocument()
    expect(document.activeElement).not.toBe(document.body)
    expect(document.activeElement?.closest('[data-portal-module]'))
      .toHaveAttribute('data-portal-module', 'weather')
  })

  const onlyOneThenWeather = async (modules: PortalModuleId[] = ['pressLatest', 'weather']) => {
    server = [release(1)]
    renderPortalSubset(modules, {
      registrations: [{ ...pressLatestRegistration, Component: Injected }],
    })
    await ready()
  }
  const focusedModule = () =>
    document.activeElement?.closest('[data-portal-module]')?.getAttribute('data-portal-module')

  it('never hands focus to the module above when it hides', async () => {
    await onlyOneThenWeather(['topStories', 'pressLatest', 'weather'])
    act(() => screen.getByRole('link', { name: 'Release 1' }).focus())
    await emit('ContentRetracted', retractedFrame(release(1)))
    expect(focusedModule()).toBe('weather')
  })

  it('rehomes focus from "See all" when the module hides', async () => {
    await onlyOneThenWeather()
    act(() => screen.getByRole('link', { name: 'See all Press Releases' }).focus())
    await emit('ContentRetracted', retractedFrame(release(1)))
    expect(focusedModule()).toBe('weather')
  })

  it('moves focus that was not focus-visible, without scrolling', async () => {
    keyboardFocus = false
    render()
    await ready()
    act(() => screen.getByRole('link', { name: 'Release 2' }).focus())
    const focus = vi.spyOn(HTMLElement.prototype, 'focus')
    await emit('ContentRetracted', retractedFrame(release(2)))
    expect(screen.getByRole('link', { name: 'Release 3' })).toHaveFocus()
    expect(focus).toHaveBeenCalledWith({ preventScroll: true })
  })

  it('moves keyboard focus with scrolling allowed', async () => {
    render()
    await ready()
    act(() => screen.getByRole('link', { name: 'Release 2' }).focus())
    const focus = vi.spyOn(HTMLElement.prototype, 'focus')
    await emit('ContentRetracted', retractedFrame(release(2)))
    expect(screen.getByRole('link', { name: 'Release 3' })).toHaveFocus()
    expect(focus).toHaveBeenCalledWith({ preventScroll: false })
  })

  it('looks for the neighbouring row only inside its own module', async () => {
    const decoy = document.createElement('div')
    decoy.innerHTML = '<div data-release-id="r3"><a href="/elsewhere">Decoy</a></div>'
    document.body.prepend(decoy)
    try {
      render()
      await ready()
      act(() => screen.getByRole('link', { name: 'Release 2' }).focus())
      await emit('ContentRetracted', retractedFrame(release(2)))
      expect(screen.getByRole('link', { name: 'Release 3' })).toHaveFocus()
    } finally {
      decoy.remove()
    }
  })

  it('does not forget shown rows while the list is unavailable after a resync', async () => {
    render()
    await ready()
    const reads = get.mock.calls.length
    act(() => connection.setState(HubConnectionState.Reconnecting))
    act(() => connection.setState(HubConnectionState.Connected))
    await waitFor(() => expect(get.mock.calls.length).toBeGreaterThan(reads), { timeout: 4000 })
    await act(async () => frames.tick())

    const answer = get.getMockImplementation() as () => Promise<AxiosResponse>
    get.mockImplementation(async () => { throw axiosError(404) })
    await refetch()
    await waitFor(() => expect(screen.queryByRole('heading')).not.toBeInTheDocument())

    // A duplicate is heard while the list is away; the list returns before the rest flushes.
    act(() => connection.emit('ContentPublished', server[0]))
    await act(async () => frames.tickOne())
    get.mockImplementation(answer)
    await refetch()
    await waitFor(() => expect(headlines()).toEqual(names(1, 2, 3)))
    await act(async () => frames.tick())
    expect(region()).toBeEmptyDOMElement()
  })

  /** A real failure of the read after a reconnect: the recheck withholds the list. */
  async function failedResync() {
    render()
    await ready()
    const answer = get.getMockImplementation() as () => Promise<AxiosResponse>
    get.mockImplementation(async () => { throw new Error('down') })
    act(() => connection.setState(HubConnectionState.Reconnecting))
    act(() => connection.setState(HubConnectionState.Connected))
    await waitFor(() => expect(screen.queryByRole('heading')).not.toBeInTheDocument())
    await act(async () => frames.tick())
    return () => get.mockImplementation(answer)
  }

  it('comes back by itself after a failed resync: no publish, no remount', async () => {
    const restore = await failedResync()
    restore()
    await waitFor(() => expect(headlines()).toEqual(names(1, 2, 3)), { timeout: 6000 })
  }, 15_000)

  it('does not forget shown rows while a FAILED resync withholds the list', async () => {
    const restore = await failedResync()
    // A duplicate is heard while the list is away; the list returns before the rest flushes.
    act(() => connection.emit('ContentPublished', server[0]))
    await act(async () => frames.tickOne())
    restore()
    await waitFor(() => expect(headlines()).toEqual(names(1, 2, 3)), { timeout: 6000 })
    await act(async () => frames.tick())
    expect(region()).toBeEmptyDOMElement()
  }, 15_000)

  it('forgets a row lost in a stream gap, so its later restore is announced', async () => {
    render()
    await ready()
    const second = server[1] as ChannelContentSummaryDto
    server = server.filter(r => r.id !== second.id)
    act(() => connection.setState(HubConnectionState.Reconnecting))
    act(() => connection.setState(HubConnectionState.Connected))
    // Before the read lands, a duplicate of a shown row is still not news.
    await emit('ContentPublished', server[0])
    expect(region()).toBeEmptyDOMElement()
    await waitFor(() => expect(headlines()).toEqual(names(1, 3)), { timeout: 4000 })
    await emit('ContentPublished', second)
    expect(region()).toHaveTextContent('1 new release')
  })

  it('keeps the hold and the focused row when the window loses focus', async () => {
    render()
    await ready()
    const link = screen.getByRole('link', { name: 'Release 2' })
    act(() => link.focus())
    fireEvent.focusOut(link) // a window blur: the element is still the active one
    await publish(later())
    expect(headlines()).toEqual(names(1, 2, 3))
    await emit('ContentRetracted', retractedFrame(release(2)))
    expect(screen.getByRole('link', { name: 'Release 3' })).toHaveFocus()
  })

  it('does not announce a duplicate or late publish of a row already shown', async () => {
    render()
    await ready()
    await emit('ContentPublished', server[1])
    expect(screen.getByTestId('live-region-announcer')).toBeEmptyDOMElement()
  })

  it('announces at most once per 5 s', async () => {
    vi.useFakeTimers()
    const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
    render()
    await advance(10)
    const region = screen.getByTestId('live-region-announcer')
    const spoken: string[] = []
    const observer = new MutationObserver(() => spoken.push(region.textContent?.trim() ?? ''))
    observer.observe(region, { childList: true, characterData: true, subtree: true })

    await publish(release(10, { publishedScenarioTime: '2026-12-02T20:00:00Z' }))
    await advance(100)
    await publish(release(11, { publishedScenarioTime: '2026-12-02T20:01:00Z' }))
    await advance(1000)
    await publish(release(12, { publishedScenarioTime: '2026-12-02T20:02:00Z' }))
    expect(spoken).toEqual(['1 new release'])
    await advance(5000)
    expect(spoken).toEqual(['1 new release', '2 new releases'])
    observer.disconnect()
  })
})

describe('Press latest: states and accessibility', () => {
  it('shows the frame skeleton while loading', () => {
    get.mockImplementation(() => new Promise(() => {}))
    render()
    expect(screen.getByTestId('module-loading')).toBeInTheDocument()
  })

  it.each([
    ['there are no releases', async () => ({ data: { items: [], nextCursor: null } }) as AxiosResponse],
    ['the read fails', async (): Promise<AxiosResponse> => { throw new Error('down') }],
  ])('hides entirely when %s', async (_name, impl) => {
    get.mockImplementation(impl)
    render()
    await waitFor(() => expect(screen.queryByRole('heading')).not.toBeInTheDocument())
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })

  it('is not mounted at all, and reads nothing, when press is disabled', () => {
    render(['news'])
    expect(screen.queryByRole('heading')).not.toBeInTheDocument()
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
    expect(get).not.toHaveBeenCalled()
  })

  it('has real headings and is axe clean', async () => {
    const { container } = render()
    await ready()
    expect(screen.getByRole('heading', { level: 2, name: 'Press Releases' })).toBeInTheDocument()
    expect(await seriousAxeViolations(container)).toEqual([])
  })
})
