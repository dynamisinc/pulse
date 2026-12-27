/**
 * Direct messages story 05: the staff page on the mock transport. AC mapping is in each
 * describe block's name.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { AxiosError, type AxiosResponse } from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ExerciseContextProvider } from '@/core/exerciseContext'
import { api } from '@/core/services/api'
import { resetSessionRole } from '@/features/controller/lifecycle/lifecycle.sessionKit.testUtils'
import { mockStaffDmSetEnabled, resetStaffDmMock } from './dmStaffMock'
import { sendStaffMessage } from './dmStaffService'
import { renderDirectMessages } from './testKit'
import { useStaffDmAvailability } from './useStaffDmAvailability'

vi.mock('@/core/auth/sessionResolver', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/auth/sessionResolver')>()),
  resolveSession: (await import('@/features/controller/lifecycle/lifecycle.sessionKit.testUtils'))
    .resolveSession,
}))

vi.setConfig({ testTimeout: 30_000 })

const HELD_TO_STAFF = 'dm-persona-dreyes_fh-persona-fulcoem'
const BOTH_STAFF = 'dm-persona-fairhavenwater-persona-fulcoem'
const BOTH_HELD = 'dm-persona-dreyes_fh-persona-mvega_fh'

beforeEach(() => resetStaffDmMock())
afterEach(() => {
  resetSessionRole()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const user = () => userEvent.setup({ delay: null })
const row = (id: string) => screen.findByTestId(`dm-row-${id}`)
const rowIds = () => screen.getAllByTestId(/^dm-row-/).map(el => el.getAttribute('data-testid'))

async function open(id: string) {
  await user().click(await row(id))
}

const composer = () => screen.findByRole('textbox', { name: /^Message as @/ })

async function typeAndSend(text: string) {
  const box = await composer()
  await user().clear(box)
  await user().type(box, text)
  await user().click(screen.getByRole('button', { name: 'Send' }))
}

/** The `params` of every conversation-list read (not the one-row availability probe). */
function listReads(spy: { mock: { calls: unknown[][] } }) {
  return spy.mock.calls
    .filter(call => call[0] === '/staff/dms/conversations')
    .map(call => (call[1] as { params: { limit: number, before?: string } }).params)
    .filter(params => params.limit > 1)
}

describe('list: needs-reply order, filter and marker (AC 1, AC 5)', () => {
  it('lists needs-reply rows first, marked with words and an icon', async () => {
    renderDirectMessages()
    const first = await row(HELD_TO_STAFF)
    expect(rowIds()[0]).toBe(`dm-row-${HELD_TO_STAFF}`)
    expect(first).toHaveAccessibleName(/Needs reply/)
    expect(within(first).getByText('Needs reply').previousSibling?.nodeName).toBe('svg')
    expect(first).toHaveAccessibleName(/Participant-held/)
    expect(await row(BOTH_STAFF)).not.toHaveAccessibleName(/Needs reply/)
    const marked = screen.getAllByTestId(/^dm-row-/)
      .map(el => el.textContent?.includes('Needs reply') === true)
    expect(marked).toEqual([...marked].sort((a, b) => Number(b) - Number(a)))
  })

  it('asks the server for needs-reply only, and by persona', async () => {
    const get = vi.spyOn(api, 'get')
    renderDirectMessages()
    await row(BOTH_STAFF)
    await user().click(screen.getByRole('checkbox', { name: /Needs reply only/ }))
    await waitFor(() => expect(screen.queryByTestId(`dm-row-${BOTH_STAFF}`)).toBeNull())
    expect(screen.getByTestId(`dm-row-${HELD_TO_STAFF}`)).toBeInTheDocument()
    expect(listReads(get).at(-1)).toMatchObject({ needsReply: true })

    await user().click(screen.getByRole('combobox', { name: 'Persona' }))
    await user().click(await screen.findByRole('option', { name: /@Newsline7$/ }))
    await waitFor(() => expect(screen.queryByTestId(`dm-row-${HELD_TO_STAFF}`)).toBeNull())
    expect(listReads(get).at(-1)).toMatchObject({ personaId: 'persona-newsline7' })
  })

  it('shows each message with origin, scenario time and wall clock (AC 1)', async () => {
    renderDirectMessages()
    await open('dm-persona-dreyes_fh-persona-newsline7')
    const messages = await screen.findAllByTestId(/^dm-message-/)
    expect(messages).toHaveLength(2)
    expect(messages[0]).toHaveTextContent('Participant')
    expect(messages[1]).toHaveTextContent('Controller as persona')
    expect(messages[1]).toHaveTextContent(/Scenario .+ · Wall .+/)
    await waitFor(() => expect(messages[1]).toHaveTextContent('Acting human: Riley Chen'))
    expect(messages[0]).toHaveTextContent('Acting human ID: human-dreyes_fh')
  })
})

describe('paging and polling (Gate 1 SG-005)', () => {
  it('loads older rows, and every poll restarts from page 1 with fresh cursors', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const get = vi.spyOn(api, 'get')
    renderDirectMessages()
    await row(HELD_TO_STAFF)
    const firstPage = rowIds().length
    expect(firstPage).toBe(25)
    await user().click(screen.getByRole('button', { name: 'Load older conversations' }))
    await waitFor(() => expect(rowIds().length).toBeGreaterThan(firstPage))
    const usedCursor = listReads(get).at(-1)?.before
    expect(usedCursor).toBeDefined()

    // A new message moves the page boundary, so the next poll must not reuse the old cursor.
    await sendStaffMessage({
      // The oldest thread (on page 2) jumps to the top.
      senderPersonaId: 'persona-fairhavenwater',
      recipientPersonaId: 'persona-fairhavenwaterupd',
      body: 'Fresh',
      clientMessageId: 'poll-1',
    })
    get.mockClear()
    await act(() => vi.advanceTimersByTimeAsync(10_500))
    await waitFor(() => expect(listReads(get).length).toBeGreaterThanOrEqual(2))
    const [page1, page2] = listReads(get)
    expect(page1?.before).toBeUndefined()
    expect(page2?.before).toBeDefined()
    expect(page2?.before).not.toBe(usedCursor)
    expect(new Set(rowIds()).size).toBe(rowIds().length)
  })

  it('pages a long thread backwards', async () => {
    for (let i = 0; i < 60; i += 1) {
      await sendStaffMessage({
        senderPersonaId: 'persona-fulcoem',
        recipientPersonaId: 'persona-fairhavenwater',
        body: `Line ${i}`,
        clientMessageId: `line-${i}`,
      })
    }
    renderDirectMessages()
    await open(BOTH_STAFF)
    expect(await screen.findAllByTestId(/^dm-message-/)).toHaveLength(50)
    await user().click(screen.getByRole('button', { name: 'Load older messages' }))
    await waitFor(() => expect(screen.getAllByTestId(/^dm-message-/)).toHaveLength(62))
    expect(screen.queryByRole('button', { name: 'Load older messages' })).toBeNull()
  })
})

describe('roles (AC 3, AC 4)', () => {
  it('gives an evaluator the messages with no composer and no New message', async () => {
    renderDirectMessages('evaluator')
    await open(HELD_TO_STAFF)
    expect((await screen.findAllByTestId(/^dm-message-/)).length).toBeGreaterThan(0)
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByRole('button', { name: 'New message' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull()
  })

  it('replies only as the side no participant holds', async () => {
    const post = vi.spyOn(api, 'post')
    renderDirectMessages()
    await open(HELD_TO_STAFF)
    expect(await composer()).toHaveAccessibleName('Message as @FulcoEM')
    expect(screen.queryByRole('radio')).toBeNull()
    expect(screen.getByTestId('persona-context-voice-notes')).toBeInTheDocument()
    await typeAndSend('Showering is safe.')
    expect(await screen.findByText(/Message sent/)).toBeInTheDocument()
    expect(post.mock.calls.at(-1)?.[1]).toMatchObject({
      senderPersonaId: 'persona-fulcoem',
      recipientPersonaId: 'persona-dreyes_fh',
      body: 'Showering is safe.',
    })
    await waitFor(() =>
      expect(screen.getByTestId(`dm-row-${HELD_TO_STAFF}`)).not.toHaveTextContent('Needs reply'))
  })

  it('lets a controller choose the side when neither is held', async () => {
    renderDirectMessages()
    await open(BOTH_STAFF)
    expect(await screen.findAllByRole('radio')).toHaveLength(2)
  })

  it('offers no composer when participants hold both sides', async () => {
    renderDirectMessages()
    await open(BOTH_HELD)
    expect(await screen.findByText(/Participants hold both personas/)).toBeInTheDocument()
    expect(screen.queryByRole('textbox')).toBeNull()
  })
})

describe('new message (AC 2)', () => {
  it('does not offer a held sender, sends, and opens the conversation', async () => {
    renderDirectMessages()
    await row(HELD_TO_STAFF)
    await user().click(screen.getByRole('button', { name: 'New message' }))
    const senders = within(await screen.findByRole('region', { name: 'Sender persona' }))
    expect(await senders.findAllByText(/@kwardFH/)).not.toHaveLength(0)
    expect(senders.queryByText(/@dreyes_fh/)).toBeNull()
    await user().type(senders.getByRole('combobox'), 'kward{Enter}')
    const recipients = within(await screen.findByRole('region', { name: 'Recipient persona' }))
    await user().type(recipients.getByRole('combobox'), 'dreyes{Enter}')
    await typeAndSend('Are you safe?')
    expect(await screen.findByRole('heading', { name: /@kwardFH/ })).toBeInTheDocument()
    expect(await screen.findByText('Are you safe?', { selector: 'li p' })).toBeInTheDocument()
  })
})

describe('send refusals', () => {
  it.each([
    ['#held', /A participant holds @FulcoEM, so staff cannot send/],
    ['#removed', /had already been delivered and has since been removed/],
    ['#bad', /Not sent\. The sender persona is not in this exercise\./],
    ['#limit', /Too many messages in a short time/],
    ['#flaky', /could not be confirmed/],
  ])('%s is explained, and the text is kept', async (word, message) => {
    renderDirectMessages()
    await open(HELD_TO_STAFF)
    await typeAndSend(`Hello ${word}`)
    expect(await screen.findByTestId('dm-send-error')).toHaveTextContent(message)
    expect(await composer()).toHaveValue(`Hello ${word}`)
  })

  it('reuses the clientMessageId on retry, and takes a new one for new text', async () => {
    const post = vi.spyOn(api, 'post')
    const sentId = (call: number) =>
      (post.mock.calls[call]?.[1] as { clientMessageId: string }).clientMessageId
    renderDirectMessages()
    await open(HELD_TO_STAFF)
    await typeAndSend('Once #flaky')
    await screen.findByTestId('dm-send-error')
    await user().click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByText(/Message sent/)
    expect(sentId(1)).toBe(sentId(0))
    await waitFor(() => expect(screen.getAllByText('Once #flaky', { selector: 'li p' }))
      .toHaveLength(1))
    await typeAndSend('Twice')
    await screen.findByText(/Message sent/)
    expect(sentId(2)).not.toBe(sentId(0))
  })

  it('retires the id after message-removed', async () => {
    const post = vi.spyOn(api, 'post')
    renderDirectMessages()
    await open(HELD_TO_STAFF)
    await typeAndSend('Gone #removed')
    await screen.findByTestId('dm-send-error')
    await user().click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2))
    const [a, b] = post.mock.calls.map(
      call => (call[1] as { clientMessageId: string }).clientMessageId)
    expect(b).not.toBe(a)
  })

  it('will not send past 1,000 characters', async () => {
    renderDirectMessages()
    await open(HELD_TO_STAFF)
    const box = await composer()
    await user().click(box)
    await user().paste('a'.repeat(1001))
    expect(screen.getByRole('button', { name: 'Send' }))
      .toHaveAttribute('aria-disabled', 'true')
    expect(box).toHaveAccessibleDescription(/too long/)
  })
})

describe('drafts, held senders and focus', () => {
  it('reuses the id after an unconfirmed send, a switch away and back', async () => {
    const post = vi.spyOn(api, 'post')
    renderDirectMessages()
    await open(BOTH_STAFF)
    const radios = await screen.findAllByRole('radio')
    // Speak as the side that is not the default, so a lost choice would show.
    const other = radios.find(radio => !(radio as HTMLInputElement).checked) as HTMLElement
    await user().click(other)
    await typeAndSend('Stored #flaky')
    await screen.findByTestId('dm-send-error')

    await open(HELD_TO_STAFF)
    expect(await composer()).toHaveValue('')
    await open(BOTH_STAFF)
    expect(await composer()).toHaveValue('Stored #flaky')
    await user().click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByText(/Message sent/)

    const [first, second] = post.mock.calls.map(call => call[1])
    expect(second).toEqual(first)
    expect(await composer()).toHaveValue('')
    await waitFor(() => expect(screen.getAllByText('Stored #flaky', { selector: 'li p' }))
      .toHaveLength(1))
  })

  it('stops offering a sender the server refused as held', async () => {
    renderDirectMessages()
    await row(HELD_TO_STAFF)
    await user().click(screen.getByRole('button', { name: 'New message' }))
    const region = async (name: string) => within(await screen.findByRole('region', { name }))
    await user().type((await region('Sender persona')).getByRole('combobox'), 'kward{Enter}')
    await user().type((await region('Recipient persona')).getByRole('combobox'), 'fulco{Enter}')
    await typeAndSend('Hello #held')
    expect(await screen.findByText(/A participant holds @kwardFH\. Choose another sender\./))
      .toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Send' }))
      .toHaveAttribute('aria-disabled', 'true')

    await user().click(screen.getByRole('button', { name: 'Choose sender persona' }))
    const senders = await region('Sender persona')
    expect(senders.queryByText(/@kwardFH/)).toBeNull()
    expect(senders.getAllByText(/@FulcoEM|@Newsline7/).length).toBeGreaterThan(0)
  })

  it('returns focus to the open row, or to New message, on close', async () => {
    renderDirectMessages()
    await open(HELD_TO_STAFF)
    await user().click(await screen.findByRole('button', { name: 'Close' }))
    expect(screen.getByTestId(`dm-row-${HELD_TO_STAFF}`)).toHaveFocus()

    await user().click(screen.getByRole('button', { name: 'New message' }))
    await user().click(await screen.findByRole('button', { name: 'Close' }))
    expect(screen.getByRole('button', { name: 'New message' })).toHaveFocus()
  })
})

/** A failed read: with a status, or (without one) a network error. */
function failure(status?: number) {
  const response = status === undefined ? undefined : { status, data: null } as AxiosResponse
  return new AxiosError('Failed', 'ERR', undefined, undefined, response)
}

const probeKey = { queryKey: ['staffDms', 'ex-mock-0001', 'availability'] }

describe('a send in flight', () => {
  function deferPost() {
    const post = api.post.bind(api)
    let release = () => {}
    const gate = new Promise<void>(resolve => {
      release = resolve
    })
    const spy = vi.spyOn(api, 'post').mockImplementation(async (url, data, config) => {
      await gate
      return post(url, data, config)
    })
    return { spy, release: () => release() }
  }

  it('locks the text and the reply side, then clears what was sent', async () => {
    const deferred = deferPost()
    renderDirectMessages()
    await open(BOTH_STAFF)
    await typeAndSend('On its way')
    const box = await composer()
    expect(box).toHaveAttribute('readonly')
    for (const radio of screen.getAllByRole('radio')) expect(radio).toBeDisabled()
    await user().type(box, ' and more')
    expect(box).toHaveValue('On its way')
    expect(deferred.spy.mock.calls[0]?.[2]).toMatchObject({ timeout: 25_000 })
    await act(async () => deferred.release())
    await screen.findByText(/Message sent/)
    expect(box).toHaveValue('')
    expect(box).not.toHaveAttribute('readonly')
  })

  it('locks the persona choices of a new message', async () => {
    const deferred = deferPost()
    renderDirectMessages()
    await row(HELD_TO_STAFF)
    await chooseNewPair()
    await typeAndSend('Checking in')
    expect(screen.getByRole('button', { name: 'Choose sender persona' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Choose recipient persona' })).toBeDisabled()
    await act(async () => deferred.release())
    expect(await screen.findByRole('heading', { name: /@kwardFH/ })).toBeInTheDocument()
  })
})

async function chooseNewPair() {
  await user().click(screen.getByRole('button', { name: 'New message' }))
  const region = async (name: string) => within(await screen.findByRole('region', { name }))
  await user().type((await region('Sender persona')).getByRole('combobox'), 'kward{Enter}')
  await user().type((await region('Recipient persona')).getByRole('combobox'), 'fulco{Enter}')
}

describe('focus, held senders, retry ids and announcements', () => {
  it('moves focus to the message field when the picker closes', async () => {
    renderDirectMessages()
    await row(HELD_TO_STAFF)
    await chooseNewPair()
    const field = await composer()
    expect(field).toHaveFocus()
    await user().click(screen.getByRole('button', { name: 'Choose recipient persona' }))
    const picker = within(await screen.findByRole('region', { name: 'Recipient persona' }))
    expect(picker.getByRole('combobox')).toHaveFocus()
    await user().type(picker.getByRole('combobox'), 'newsline{Enter}')
    expect(field).toHaveFocus()
  })

  it('stops an open thread offering a sender refused elsewhere', async () => {
    renderDirectMessages()
    await open(HELD_TO_STAFF)
    await typeAndSend('Again #held')
    expect(await screen.findByText(/A participant now holds @FulcoEM/)).toBeInTheDocument()
    // This row still says nobody holds FulcoEM.
    await open(BOTH_STAFF)
    expect(await composer()).toHaveAccessibleName('Message as @FairhavenWater')
    expect(screen.queryByRole('radio')).toBeNull()
  })

  it('reuses the id of earlier unconfirmed text', async () => {
    const post = vi.spyOn(api, 'post').mockRejectedValue(failure())
    renderDirectMessages()
    await open(HELD_TO_STAFF)
    for (const text of ['First', 'Second', 'First']) {
      await typeAndSend(text)
      await screen.findByTestId('dm-send-error')
    }
    const ids = post.mock.calls.map(
      call => (call[1] as { clientMessageId: string }).clientMessageId)
    expect(ids[2]).toBe(ids[0])
    expect(ids[1]).not.toBe(ids[0])
  })

  it('announces a second identical arrival again', async () => {
    const { client } = renderDirectMessages()
    await open(BOTH_STAFF)
    await screen.findAllByTestId(/^dm-message-/)
    const region = screen.getByTestId('dm-arrivals')
    const spoken: string[] = []
    const observer = new MutationObserver(() => spoken.push(region.textContent ?? ''))
    observer.observe(region, { childList: true, characterData: true, subtree: true })
    for (const [n, body] of ['One', 'Two'].entries()) {
      await sendStaffMessage({
        senderPersonaId: 'persona-fulcoem',
        recipientPersonaId: 'persona-fairhavenwater',
        body,
        clientMessageId: `say-${n}`,
      })
      await act(() => client.refetchQueries({ queryKey: ['staffDms'] }))
      await waitFor(() =>
        expect(spoken.filter(text => text === '1 new message')).toHaveLength(n + 1))
    }
    observer.disconnect()
  })
})

// What guards SG-4 is the `aria-disabled` assertion and "Enter does not post again". The focus
// check alone does not: jsdom keeps focus on a button that becomes `disabled`.
describe('Send keeps keyboard focus', () => {
  const send = () => screen.getByRole('button', { name: /^(Send|Sending…)$/ })

  it('stays on the button during and after a send', async () => {
    let release = () => {}
    const gate = new Promise<void>(resolve => {
      release = resolve
    })
    const post = api.post.bind(api)
    const spy = vi.spyOn(api, 'post').mockImplementation(async (url, data, config) => {
      await gate
      return post(url, data, config)
    })
    renderDirectMessages()
    await open(HELD_TO_STAFF)
    await typeAndSend('Stay here')
    expect(send()).toHaveFocus()
    expect(send()).toHaveAttribute('aria-disabled', 'true')
    await user().keyboard('{Enter}')
    expect(spy).toHaveBeenCalledTimes(1)
    await act(async () => release())
    await screen.findByText(/Message sent/)
    expect(send()).toHaveFocus()
  })

  it('stays on the button after a held refusal, which it then ignores', async () => {
    const post = vi.spyOn(api, 'post')
    renderDirectMessages()
    await row(HELD_TO_STAFF)
    await chooseNewPair()
    await typeAndSend('Hello #held')
    await screen.findByTestId('dm-send-error')
    expect(send()).toHaveFocus()
    expect(send()).toHaveAttribute('aria-disabled', 'true')
    await user().keyboard('{Enter}')
    expect(post).toHaveBeenCalledTimes(1)
  })
})

describe('retry ids', () => {
  const ids = (spy: { mock: { calls: unknown[][] } }) =>
    spy.mock.calls.map(call => (call[1] as { clientMessageId: string }).clientMessageId)

  it('reuses the id after a timeout with no response', async () => {
    const post = vi.spyOn(api, 'post')
      .mockRejectedValueOnce(new AxiosError('timeout of 25000ms exceeded', 'ECONNABORTED'))
    renderDirectMessages()
    await open(HELD_TO_STAFF)
    await typeAndSend('Slow one')
    expect(await screen.findByTestId('dm-send-error')).toHaveTextContent(/could not be confirmed/)
    await user().click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByText(/Message sent/)
    expect(ids(post)[1]).toBe(ids(post)[0])
  })

  it('keeps other unconfirmed ids when one send succeeds', async () => {
    const post = vi.spyOn(api, 'post').mockRejectedValueOnce(failure())
    renderDirectMessages()
    await open(HELD_TO_STAFF)
    await typeAndSend('Unconfirmed')
    await screen.findByTestId('dm-send-error')
    await typeAndSend('Goes through')
    await screen.findByText(/Message sent/)
    await typeAndSend('Unconfirmed')
    await screen.findByText(/Message sent/)
    expect(ids(post)[2]).toBe(ids(post)[0])
    expect(ids(post)[1]).not.toBe(ids(post)[0])
  })
})

describe('load failures', () => {
  it('keeps one alert through repeated failed polls', async () => {
    const get = api.get.bind(api)
    vi.spyOn(api, 'get').mockImplementation((url, config) =>
      url === '/staff/dms/conversations' && (config?.params as { limit: number }).limit > 1
        ? Promise.reject(failure(400))
        : get(url, config))
    const { client } = renderDirectMessages()
    const alert = await screen.findByRole('alert')
    const poll = client.refetchQueries({ queryKey: ['staffDms', 'ex-mock-0001', 'list'] })
    expect(screen.getByRole('alert')).toBe(alert)
    await act(() => poll)
    expect(screen.getByRole('alert')).toBe(alert)
  })
})

/** Fails only the staff DM reads: the session and exercise reads still answer. */
function failDmReads(status?: number) {
  const get = api.get.bind(api)
  return vi.spyOn(api, 'get').mockImplementation((url, config) =>
    url.startsWith('/staff/dms') ? Promise.reject(failure(status)) : get(url, config))
}

/** The probe's answer alone: the route would leave the page, and stop asking, on a 403. */
function Listed() {
  return <p data-testid="listed">{useStaffDmAvailability().status}</p>
}

function renderListed() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <ExerciseContextProvider>
        <Listed />
      </ExerciseContextProvider>
    </QueryClientProvider>,
  )
  return { client }
}

describe('availability failures', () => {
  it.each([401, 403])('keeps the page unlisted on a %s before any answer', async status => {
    failDmReads(status)
    renderDirectMessages()
    expect(await screen.findByText('Default staff page')).toBeInTheDocument()
  })

  it('shows a retry, not the page, on a network error before any answer', async () => {
    failDmReads()
    renderDirectMessages()
    expect(await screen.findByRole('button', { name: 'Try again' }, { timeout: 5000 }))
      .toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Direct messages' })).toBeNull()
  })

  it.each([403, 404])('removes the page when a %s follows a good answer', async status => {
    const { client } = renderDirectMessages()
    await row(HELD_TO_STAFF)
    failDmReads(status)
    await act(() => client.refetchQueries(probeKey))
    expect(await screen.findByText('Default staff page')).toBeInTheDocument()
  })

  it('stays unlisted when a 503 follows a 403', async () => {
    const { client } = renderListed()
    const listed = () => screen.getByTestId('listed')
    await waitFor(() => expect(listed()).toHaveTextContent(/^available$/))
    const forbidden = failDmReads(403)
    await act(() => client.refetchQueries(probeKey))
    await waitFor(() => expect(listed()).toHaveTextContent(/^unavailable$/))
    forbidden.mockRestore()
    const down = failDmReads(503)
    await act(() => client.refetchQueries(probeKey))
    expect(down).toHaveBeenCalled()
    expect(listed()).toHaveTextContent(/^unavailable$/)
  })

  it('lists the page again when the list answers after a 403', async () => {
    const { client } = renderListed()
    const listed = () => screen.getByTestId('listed')
    await waitFor(() => expect(listed()).toHaveTextContent(/^available$/))
    const forbidden = failDmReads(403)
    await act(() => client.refetchQueries(probeKey))
    await waitFor(() => expect(listed()).toHaveTextContent(/^unavailable$/))
    forbidden.mockRestore()
    await act(() => client.refetchQueries(probeKey))
    await waitFor(() => expect(listed()).toHaveTextContent(/^available$/))
  })

  it.each([401, undefined, 503])(
    'keeps the page and its draft through a later failure (%s)',
    async status => {
      const { client } = renderDirectMessages()
      await open(HELD_TO_STAFF)
      await user().type(await composer(), 'Half written')
      const get = failDmReads(status)
      await act(() => client.refetchQueries(probeKey))
      expect(get).toHaveBeenCalled()
      expect(screen.getByRole('heading', { name: 'Direct messages' })).toBeInTheDocument()
      expect(await composer()).toHaveValue('Half written')
    },
  )
})

describe('availability (AC 6)', () => {
  it('sends a typed URL to the default page when the feature is off (404)', async () => {
    mockStaffDmSetEnabled(false)
    renderDirectMessages()
    expect(await screen.findByText('Default staff page')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Direct messages' })).toBeNull()
  })
})
