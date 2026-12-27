/**
 * Direct messages story 05: the staff page on the mock transport. AC mapping is in each
 * describe block's name.
 */
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/core/services/api'
import { resetSessionRole } from '@/features/controller/lifecycle/lifecycle.sessionKit.testUtils'
import { mockStaffDmSetEnabled, resetStaffDmMock } from './dmStaffMock'
import { sendStaffMessage } from './dmStaffService'
import { renderDirectMessages } from './testKit'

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
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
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
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()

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

describe('availability (AC 6)', () => {
  it('sends a typed URL to the default page when the feature is off (404)', async () => {
    mockStaffDmSetEnabled(false)
    renderDirectMessages()
    expect(await screen.findByText('Default staff page')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Direct messages' })).toBeNull()
  })
})
