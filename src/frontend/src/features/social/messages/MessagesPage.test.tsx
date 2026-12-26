/**
 * features/social/messages/MessagesPage.test.tsx
 * ---------------------------------------------------------------------------
 * Story 04 through the whole channel on the mock API (`dmMock`): layouts, unread,
 * send and retry, who gets DMs at all, inert bodies, reading position, polling.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { focusManager } from '@tanstack/react-query'
import { AxiosError, type AxiosResponse } from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MOCK_SESSION_BASE } from '@/core/auth/mockSession'
import { api } from '@/core/services/api'
import { resetExerciseClock } from '@/core/clock'
import { resetTelemetryBuffer } from '@/core/telemetry'
import { EXERCISE_ENDED_WRITE_MESSAGE } from '@/features/participant-shell/writeGate'
import { PHONE_QUERY } from '../layout/frameMetrics'
import { renderChannel } from '../layout/renderChannel.testUtils'
import { mockDmConfigure, mockDmReceive, resetDmMock } from './dmMock'
import { resetDmOutbox } from './dmOutbox'
import { LIST_POLL_MS, THREAD_POLL_MS } from './dmQueries'

const NEWSLINE = '/messages?with=persona-newsline7'

function stubPhone() {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === PHONE_QUERY,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
}

const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const history = () => screen.getByRole('group', { name: 'Message history' })
const composer = () => screen.findByRole('textbox', { name: /^Message to / })
const route = () => screen.getByTestId('social-main').getAttribute('data-route')
const messagesLink = () => screen.findByRole('link', { name: /^Messages/ })
const exchangeLoaded = () => screen.findByText('Great, quoting that. Thanks.', {
  selector: 'p',
})

beforeEach(() => {
  resetDmMock()
  resetDmOutbox()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  focusManager.setFocused(undefined)
  Object.assign(MOCK_SESSION_BASE, { isReadOnly: false })
  resetExerciseClock()
  resetTelemetryBuffer()
})

describe('two panes (wide)', () => {
  it('lists conversations beside a placeholder, with the disclosure and no right rail', async () => {
    renderChannel({ entries: ['/messages'] })
    const list = await screen.findByRole('list', { name: 'Conversations' })
    expect(within(list).getAllByRole('link')).toHaveLength(3)
    expect(screen.getByText('Select a conversation.')).toBeInTheDocument()
    expect(screen.getByTestId('dm-disclosure')).toBeVisible()
    expect(screen.getByRole('heading', { level: 1, name: 'Messages' })).toBeInTheDocument()
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument()
  })

  it('shows unread as text in the list and the nav name, and opening clears it', async () => {
    const user = userEvent.setup()
    renderChannel({ entries: ['/messages'] })
    const link = await messagesLink()
    expect(link).toHaveAccessibleName('Messages, 1 unread')
    expect(screen.getByTestId('messages-badge')).toHaveTextContent('1')
    expect(screen.getByTestId('dm-unread')).toHaveTextContent('1 unread')

    await user.click(screen.getByRole('link', { name: /Newsline 7/ }))
    await exchangeLoaded()
    expect(history()).toHaveTextContent('Can you confirm the advisory zones')
    expect(screen.getByRole('list', { name: 'Conversations' })).toBeInTheDocument()
    await waitFor(() => expect(link).toHaveAccessibleName('Messages'))
    expect(screen.queryByTestId('dm-unread')).not.toBeInTheDocument()
    expect(screen.queryByTestId('messages-badge')).not.toBeInTheDocument()
    expect(screen.getByTestId('dm-disclosure')).toBeVisible()
  })
})

describe('phone', () => {
  it('shows the list, then the thread with Back, the disclosure in both', async () => {
    stubPhone()
    const user = userEvent.setup()
    renderChannel({ entries: ['/messages'] })
    const row = await screen.findByRole('link', { name: /Newsline 7/ })
    expect(screen.queryByRole('group', { name: 'Message history' })).not.toBeInTheDocument()
    expect(screen.getByTestId('dm-disclosure')).toBeVisible()
    expect(within(screen.getByTestId('bottom-tab-bar'))
      .getByRole('link', { name: 'Messages, 1 unread' })).toBeInTheDocument()

    await user.click(row)
    const heading = await screen.findByRole('heading', { level: 1, name: 'Newsline 7' })
    expect(heading).toHaveFocus()
    expect(screen.queryByTestId('dm-list-pane')).not.toBeInTheDocument()
    expect(screen.getByTestId('dm-disclosure')).toBeVisible()

    await user.click(screen.getByRole('button', { name: 'Back' }))
    expect(await screen.findByRole('link', { name: /Newsline 7/ })).toHaveFocus()
    expect(screen.queryByRole('group', { name: 'Message history' })).not.toBeInTheDocument()
  })
})

describe('sending', () => {
  it('sends on Enter, shows the message at once, and only once', async () => {
    const user = userEvent.setup()
    renderChannel({ entries: [NEWSLINE] })
    await exchangeLoaded()
    const post = vi.spyOn(api, 'post')
    await user.type(await composer(), 'Zones 2-4 only.{Enter}')
    expect(within(history()).getByText('Zones 2-4 only.')).toBeInTheDocument()
    expect(await composer()).toHaveValue('')
    await waitFor(() => expect(within(history()).queryByText('Sending…')).not.toBeInTheDocument())
    expect(within(history()).getAllByText('Zones 2-4 only.')).toHaveLength(1)
    expect(post.mock.calls.filter(([url]) => url === '/dms/messages')).toHaveLength(1)
  })

  it('keeps a failed message with Retry, reusing the id so it cannot duplicate', async () => {
    const user = userEvent.setup()
    renderChannel({ entries: [NEWSLINE] })
    await exchangeLoaded()
    const post = vi.spyOn(api, 'post')
    mockDmConfigure({ failingSends: 1 })
    await user.type(await composer(), 'Stand by.')
    await user.click(screen.getByRole('button', { name: 'Send' }))
    const retry = await screen.findByRole('button', { name: 'Retry' })
    expect(history()).toHaveTextContent('Stand by.')
    expect(history()).toHaveTextContent('Not sent.')

    await user.click(retry)
    await waitFor(() => expect(history()).not.toHaveTextContent('Not sent.'))
    expect(within(history()).getAllByText('Stand by.')).toHaveLength(1)
    const ids = post.mock.calls
      .filter(([url]) => url === '/dms/messages')
      .map(([, body]) => (body as { clientMessageId: string }).clientMessageId)
    expect(ids).toHaveLength(2)
    expect(ids[0]).toBe(ids[1])
  })

  it('starts a conversation from another profile’s Message button', async () => {
    const user = userEvent.setup()
    renderChannel({ entries: ['/kwardFH'] })
    await user.click(await screen.findByRole('button', { name: /^Message Keisha/ }))
    expect(route()).toBe('messages')
    await user.type(await composer(), 'Are you on the north side?{Enter}')
    const list = await screen.findByRole('list', { name: 'Conversations' })
    expect(await within(list).findByRole('link', { name: /Keisha/ }))
      .toHaveAttribute('aria-current', 'true')
  })

  it('has no Message button on the viewer’s own profile', async () => {
    renderChannel({ entries: ['/dreyes_fh'] })
    await messagesLink()
    expect(screen.queryByRole('button', { name: /^Message / })).not.toBeInTheDocument()
  })

  it('keeps script and markup inert', async () => {
    mockDmReceive('persona-newsline7', '<img src=x onerror="alert(1)"> hi')
    const user = userEvent.setup()
    renderChannel({ entries: [NEWSLINE] })
    await within(await screen.findByTestId('dm-scroller'))
      .findByText('<img src=x onerror="alert(1)"> hi')
    expect(history().querySelector('img')).toBeNull()
    await user.type(await composer(), '<script>alert(1)</script>{Enter}')
    expect(history()).not.toHaveTextContent('alert(1)</script>')
    expect(screen.getByText('That message can’t be sent.')).toBeInTheDocument()
    expect(history().querySelector('script')).toBeNull()
  })
})

describe('absent, not disabled', () => {
  async function expectNoDms() {
    await waitFor(() => expect(route()).toBe('home'))
    await screen.findAllByTestId('post-card')
    expect(screen.queryByRole('link', { name: /^Messages/ })).not.toBeInTheDocument()
    expect(screen.queryByTestId('messages-page')).not.toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: /^Message to / })).not.toBeInTheDocument()
  }

  it.each(['readOnly', 'preview', 'kiosk'] as const)(
    '%s mount: no item, /messages goes Home, and the list is never asked for',
    async variant => {
      const get = vi.spyOn(api, 'get')
      renderChannel({ entries: [NEWSLINE], variant })
      await expectNoDms()
      expect(get.mock.calls.some(([url]) => url.startsWith('/dms'))).toBe(false)
    },
  )

  it('read-only session: nothing', async () => {
    Object.assign(MOCK_SESSION_BASE, { isReadOnly: true })
    renderChannel({ entries: [NEWSLINE] })
    await expectNoDms()
  })

  it.each([
    ['switched off (404)', { enabled: false }],
    ['not eligible (403)', { eligible: false }],
  ])('%s: no entry point anywhere', async (_name, patch) => {
    mockDmConfigure(patch)
    renderChannel({ entries: [NEWSLINE] })
    await expectNoDms()
  })

  it('switched off: no Message button on a profile', async () => {
    mockDmConfigure({ enabled: false })
    renderChannel({ entries: ['/FulcoEM'] })
    await screen.findAllByTestId('post-card')
    expect(screen.queryByRole('button', { name: /^Message / })).not.toBeInTheDocument()
  })

  it('after the exercise ends: readable, but no composer and no Message button', async () => {
    const { setShellMount } = renderChannel({ entries: [NEWSLINE] })
    await exchangeLoaded()
    await composer()
    setShellMount({ ended: true })
    expect(screen.queryByRole('textbox', { name: /^Message to / })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Send' })).not.toBeInTheDocument()
    expect(history()).toHaveTextContent('Great, quoting that.')
  })
})

describe('arriving messages', () => {
  /** jsdom lays nothing out: give the scroll region a size. */
  function sizeScroller(element: HTMLElement) {
    Object.defineProperties(element, {
      scrollHeight: { configurable: true, value: 1000 },
      clientHeight: { configurable: true, value: 300 },
      scrollTop: { configurable: true, writable: true, value: 100 },
    })
  }

  it('holds the reading position when scrolled up and offers New messages', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    renderChannel({ entries: [NEWSLINE] })
    await exchangeLoaded()
    const scroller = screen.getByTestId('dm-scroller')
    sizeScroller(scroller)
    fireEvent.scroll(scroller)

    for (let i = 0; i < 20; i += 1) mockDmReceive('persona-newsline7', `burst ${i}`)
    await advance(THREAD_POLL_MS)
    await within(scroller).findByText('burst 19')
    expect(scroller.scrollTop).toBe(100)
    const jump = screen.getByRole('button', { name: 'New messages' })
    // Unread while the reader is scrolled away from them.
    await advance(LIST_POLL_MS)
    expect(await messagesLink()).toHaveAccessibleName('Messages, 20 unread')

    fireEvent.click(jump)
    expect(scroller.scrollTop).toBe(1000)
    expect(screen.queryByRole('button', { name: 'New messages' })).not.toBeInTheDocument()
    await waitFor(async () => expect(await messagesLink()).toHaveAccessibleName('Messages'))
  })

  it('announces through one polite region, batched', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    renderChannel({ entries: [NEWSLINE] })
    await exchangeLoaded()
    const live = screen.getByTestId('dm-live')
    expect(live).toHaveAttribute('aria-live', 'polite')
    expect(live).toHaveTextContent('')
    for (let i = 0; i < 5; i += 1) mockDmReceive('persona-newsline7', `burst ${i}`)
    await advance(THREAD_POLL_MS)
    await waitFor(() => expect(live).toHaveTextContent('5 new messages from Newsline 7'))
  })

  it('stops polling while the tab is hidden', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    renderChannel({ entries: [NEWSLINE] })
    await exchangeLoaded()
    const get = vi.spyOn(api, 'get')
    const dmReads = () => get.mock.calls.filter(([url]) => url.startsWith('/dms')).length

    await advance(LIST_POLL_MS + 100)
    expect(dmReads()).toBeGreaterThanOrEqual(3)
    act(() => focusManager.setFocused(false))
    const before = dmReads()
    await advance(LIST_POLL_MS * 3)
    expect(dmReads()).toBe(before)
  })
})

describe('refusals, counts and errors', () => {
  const refuse = (status: number) => vi.spyOn(api, 'post').mockRejectedValueOnce(
    new AxiosError('x', 'E', undefined, undefined, { status } as AxiosResponse),
  )

  it('paused writes (409): no Retry, the text goes back to the composer', async () => {
    const user = userEvent.setup()
    renderChannel({ entries: [NEWSLINE] })
    await exchangeLoaded()
    refuse(409)
    await user.type(await composer(), 'Holding.{Enter}')
    await within(history()).findByText(/wasn’t accepted right now/)
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
    await waitFor(async () => expect(await composer()).toHaveValue('Holding.'))

    await user.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(history()).not.toHaveTextContent('wasn’t accepted'))
    expect(within(history()).getAllByText('Holding.')).toHaveLength(1)
  })

  it('a send refused because the exercise ended says so, with no Retry', async () => {
    const user = userEvent.setup()
    const { setShellMount } = renderChannel({ entries: [NEWSLINE] })
    await exchangeLoaded()
    refuse(403)
    await user.type(await composer(), 'Too late.{Enter}')
    await within(history()).findByText(/wasn’t accepted right now/)
    setShellMount({ ended: true })
    expect(history()).toHaveTextContent(EXERCISE_ENDED_WRITE_MESSAGE)
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
  })

  it('announces the character count only at thresholds, not per keystroke', async () => {
    renderChannel({ entries: [NEWSLINE] })
    await exchangeLoaded()
    const box = await composer()
    const spoken = screen.getByTestId('dm-count-status')
    const type = (length: number) => fireEvent.change(box, { target: { value: 'a'.repeat(length) } })

    type(899)
    expect(spoken).toHaveTextContent('')
    expect(box).not.toHaveAttribute('aria-describedby')
    type(900)
    expect(spoken).toHaveTextContent('100 or fewer characters left')
    type(950)
    expect(spoken).toHaveTextContent('100 or fewer characters left')
    expect(box).toHaveAccessibleDescription('50 characters left')
    expect(screen.getByText('50 characters left').closest('[role], [aria-live]')).toBeNull()
    type(985)
    expect(spoken).toHaveTextContent('20 or fewer characters left')
    type(1000)
    expect(spoken).toHaveTextContent('No characters left')
  })

  it('shows scenario times', async () => {
    renderChannel({ entries: [NEWSLINE] })
    await exchangeLoaded()
    const times = [...history().querySelectorAll('time')].map(t => t.getAttribute('datetime'))
    expect(Date.parse(times.at(-1) ?? '')).toBe(Date.parse('2033-09-04T14:27:00Z'))
  })

  it('a failed first read says so, sized like the page', async () => {
    const real = api.get.bind(api)
    vi.spyOn(api, 'get').mockImplementation((url, config) => (url.startsWith('/dms')
      ? Promise.reject(new Error('down'))
      : real(url, config)))
    renderChannel({ entries: ['/messages'] })
    const page = await screen.findByTestId('messages-error', {}, { timeout: 5000 })
    expect(page).toHaveTextContent('Messages aren’t available right now.')
    expect(page.style.getPropertyValue('--dm-top')).not.toBe('')
  })
})

describe('review folds', () => {
  const refuseOnce = () => new AxiosError(
    'x', 'E', undefined, undefined, { status: 409 } as AxiosResponse,
  )

  it('keeps every refused message until its text has been back in the composer', async () => {
    const user = userEvent.setup()
    renderChannel({ entries: [NEWSLINE] })
    await exchangeLoaded()
    vi.spyOn(api, 'post')
      .mockRejectedValueOnce(refuseOnce())
      .mockRejectedValueOnce(refuseOnce())
    const box = await composer()
    fireEvent.change(box, { target: { value: 'First A' } })
    fireEvent.submit(box)
    fireEvent.change(box, { target: { value: 'Second B' } })
    fireEvent.submit(box)

    await waitFor(() => expect(box).toHaveValue('First A'))
    await user.click(screen.getByRole('button', { name: 'Send' }))
    // A went again; B is not lost, and is next in the composer.
    await waitFor(() => expect(box).toHaveValue('Second B'))
    expect(within(history()).getAllByText('First A')).toHaveLength(1)
    expect(within(history()).getByText('Second B')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(history()).not.toHaveTextContent('wasn’t accepted'))
    expect(within(history()).getAllByText('Second B')).toHaveLength(1)
  })

  it('does not overwrite a newer draft, and keeps the refused message', async () => {
    renderChannel({ entries: [NEWSLINE] })
    await exchangeLoaded()
    vi.spyOn(api, 'post').mockRejectedValueOnce(refuseOnce())
    const box = await composer()
    fireEvent.change(box, { target: { value: 'Refused one' } })
    fireEvent.submit(box)
    fireEvent.change(box, { target: { value: 'Newer draft' } })
    await within(history()).findByText(/wasn’t accepted/)
    expect(box).toHaveValue('Newer draft')

    fireEvent.submit(box)
    await waitFor(() => expect(box).toHaveValue('Refused one'))
    expect(within(history()).getByText('Refused one')).toBeInTheDocument()
  })

  /** Every DM read named by `failing` errors once (and its retry), then hangs. */
  function failThenHang(failing: (url: string) => boolean) {
    const real = api.get.bind(api)
    let calls = 0
    vi.spyOn(api, 'get').mockImplementation((url, config) => {
      if (!failing(url)) return real(url, config)
      calls += 1
      return calls <= 2 ? Promise.reject(new Error('down')) : new Promise(() => {})
    })
    return () => calls
  }

  it.each([
    ['list', (url: string) => url === '/dms/conversations', '/messages', LIST_POLL_MS],
    ['thread', (url: string) => url.endsWith('/messages'), NEWSLINE, THREAD_POLL_MS],
  ])('keeps the %s error on screen while it is asked again', async (_n, failing, entry, poll) => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const calls = failThenHang(failing)
    renderChannel({ entries: [entry] })
    await advance(2000)
    const message = await screen.findByText('Messages aren’t available right now.')
    await advance(poll + 100)
    expect(calls()).toBeGreaterThan(2)
    expect(message).toBeInTheDocument()
    expect(screen.queryByText('Loading messages…')).not.toBeInTheDocument()
    expect(screen.queryByTestId('dm-resolving')).not.toBeInTheDocument()
  })

  it('does not announce, on return, what arrived while the thread was closed', async () => {
    const user = userEvent.setup()
    renderChannel({ entries: [NEWSLINE] })
    await exchangeLoaded()
    await user.click(screen.getByRole('link', { name: /Marisol/ }))
    await within(history()).findByText(/block group/)
    mockDmReceive('persona-newsline7', 'While you were away')
    await user.click(screen.getByRole('link', { name: /Newsline 7/ }))
    await within(await screen.findByTestId('dm-scroller')).findByText('While you were away')
    expect(screen.getByTestId('dm-live')).toHaveTextContent('')
  })

  it('stays at the bottom when the history shrinks, unless scrolled up', async () => {
    const resized = new Map<Element, () => void>()
    vi.stubGlobal('ResizeObserver', class {
      private readonly callback: () => void
      constructor(callback: () => void) { this.callback = callback }
      observe(element: Element) { resized.set(element, this.callback) }
      disconnect() {}
    })
    renderChannel({ entries: [NEWSLINE] })
    await exchangeLoaded()
    const scroller = screen.getByTestId('dm-scroller')
    Object.defineProperties(scroller, {
      scrollHeight: { configurable: true, value: 1000 },
      clientHeight: { configurable: true, value: 300 },
      scrollTop: { configurable: true, writable: true, value: 700 },
    })
    fireEvent.scroll(scroller)
    scroller.scrollTop = 600 // the browser leaves the offset short after a shrink
    act(() => resized.get(scroller)?.())
    expect(scroller.scrollTop).toBe(1000)

    scroller.scrollTop = 100
    fireEvent.scroll(scroller)
    act(() => resized.get(scroller)?.())
    expect(scroller.scrollTop).toBe(100)
  })
})

describe('order and discarding', () => {
  it('keeps the server order, moving a conversation up when it is written to', async () => {
    const user = userEvent.setup()
    renderChannel({ entries: ['/messages?with=persona-fulcoem'] })
    const list = await screen.findByRole('list', { name: 'Conversations' })
    const first = () => within(list).getAllByRole('link')[0]
    expect(first()).toHaveTextContent('Newsline 7')
    await user.type(await composer(), 'Got it.{Enter}')
    await waitFor(() => expect(first()).toHaveTextContent('Fulton County EM'))
  })

  async function refusedSend() {
    const rendered = renderChannel({ entries: [NEWSLINE] })
    await exchangeLoaded()
    vi.spyOn(api, 'post').mockRejectedValueOnce(
      new AxiosError('x', 'E', undefined, undefined, { status: 409 } as AxiosResponse),
    )
    const box = await composer()
    fireEvent.change(box, { target: { value: 'Never mind' } })
    fireEvent.submit(box)
    await within(history()).findByText(/wasn’t accepted/)
    await waitFor(() => expect(box).toHaveValue('Never mind'))
    return { ...rendered, box }
  }

  it('discards a refused message and its restored text without sending', async () => {
    const user = userEvent.setup()
    const { box } = await refusedSend()
    await user.click(screen.getByRole('button', { name: 'Discard' }))
    expect(history()).not.toHaveTextContent('Never mind')
    expect(box).toHaveValue('')
    expect(box).toHaveFocus()
  })

  it('offers no Discard when the session cannot write', async () => {
    const { setShellMount } = await refusedSend()
    setShellMount({ ended: true })
    expect(history()).toHaveTextContent('Never mind')
    expect(screen.queryByRole('button', { name: 'Discard' })).not.toBeInTheDocument()
  })
})
