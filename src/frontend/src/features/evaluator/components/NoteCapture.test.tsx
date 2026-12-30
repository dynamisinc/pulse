/**
 * Evaluator notes on the live timeline (evaluator-tools story 02, F1-F3 and F6): opening the
 * popover, saving, keyboard use, focus, who sees the controls, and the wire shape of the write.
 * A real build (`USE_MOCK_DATA` off) with the HTTP client and session stubbed.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AxiosError, AxiosHeaders } from 'axios'
import { ThemeProvider } from '@mui/material/styles'
import {
  focusManager,
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query'
import { cobraTheme } from '@/theme/cobraTheme'
import { api } from '@/core/services/api'
import { seriousAxeViolations } from '@/test/axe'
import { page, row } from '../timeline.testKit'
import type { TimelineRow } from '../services/timelineService'
import { TimelineExplorer, type TimelineMockTools } from './TimelineExplorer'

const session = vi.hoisted(() => ({ role: 'evaluator' }))

vi.mock('@/core/config/mockData', () => ({ USE_MOCK_DATA: false }))
vi.mock('@/core/auth', () => ({ useOptionalSession: () => ({ role: session.role }) }))
vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-a', timeZone: 'America/New_York' }),
}))
vi.mock('@/core/services/api', () => ({ api: { get: vi.fn(), post: vi.fn() } }))

const get = vi.mocked(api.get)
const post = vi.mocked(api.post)

const noteRow: TimelineRow = row('note:n1', 9, {
  kind: 'note',
  channel: 'system',
  origin: 'evaluator',
  actorName: 'E. Vale',
  text: 'Saved body',
  mediaCount: null,
  target: { type: 'note', id: 'note:n1' },
  note: { category: 'strength', anchor: { kind: 'moment' } },
})

let items: TimelineRow[]

beforeEach(() => {
  session.role = 'evaluator'
  items = [row('b', 2, { personaHandle: 'bee' }), row('a', 1)]
  get.mockReset()
  get.mockImplementation(() => Promise.resolve({ data: page(items) }))
  post.mockReset()
  post.mockImplementation(() => {
    items = [noteRow, ...items]
    return Promise.resolve({ status: 201, data: { id: noteRow.id } })
  })
})

async function renderExplorer() {
  const client = new QueryClient()
  render(
    <QueryClientProvider client={client}>
      <ThemeProvider theme={cobraTheme}>
        <TimelineExplorer />
      </ThemeProvider>
    </QueryClientProvider>,
  )
  await screen.findByTestId('timeline-row-b')
  return { user: userEvent.setup() }
}

const rowButton = (id: string) => (
  within(screen.getByTestId(`timeline-row-${id}`)).getByRole('button', { name: /^Add note:/ })
)
const toolbarButton = () => screen.getByRole('button', { name: 'Add moment note' })
const dialog = () => screen.getByRole('dialog', { name: 'NEW NOTE' })
const field = () => within(dialog()).getByRole('textbox', { name: 'Note' })
const chip = (name: RegExp) => within(dialog()).getByRole('button', { name })
const sentBody = () => post.mock.calls[0]?.[1]

describe('NoteCapture', () => {
  it('opens from a row, the toolbar and B, focused, for evaluators only', async () => {
    const { user } = await renderExplorer()

    await user.click(rowButton('b'))
    expect(field()).toHaveFocus()
    expect(field()).toHaveValue('')
    expect(dialog()).toHaveAccessibleDescription(/About: Actor b @bee · .*10:02/)
    expect(chip(/OBSERVATION/)).toHaveAttribute('aria-pressed', 'true')
    expect(dialog()).not.toHaveAttribute('aria-modal', 'true')
    await user.keyboard('{Escape}')

    await user.click(toolbarButton())
    expect(field()).toHaveFocus()
    expect(dialog()).toHaveAccessibleDescription('About: this moment (now)')
    await user.keyboard('{Escape}')

    rowButton('a').focus()
    await user.keyboard('b')
    expect(field()).toHaveFocus()
    expect(field()).toHaveValue('')
    expect(dialog()).toHaveAccessibleDescription(/About: Actor a/)
  })

  it.each(['controller', 'planner'])('shows a %s no controls and no note rows', async role => {
    session.role = role
    items = [noteRow, ...items]
    await renderExplorer()

    expect(screen.queryByRole('button', { name: /add .*note/i })).not.toBeInTheDocument()
    expect(screen.queryByTestId('timeline-row-note:n1')).not.toBeInTheDocument()
    fireEvent.keyDown(screen.getByTestId('timeline-row-b'), { key: 'b' })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('offers "Add note" on post, reply and takedown rows only', async () => {
    items = [
      row('t', 5, { kind: 'takedown' }),
      row('r', 4, { kind: 'reply' }),
      row('c', 3, { kind: 'content_published', target: { type: 'contentItem', id: 'c' } }),
      row('b', 2),
    ]
    await renderExplorer()
    expect(rowButton('t')).toBeInTheDocument()
    expect(rowButton('r')).toBeInTheDocument()
    expect(within(screen.getByTestId('timeline-row-c')).queryByRole('button')).toBeNull()
  })

  it('B works only inside a row and not while typing', async () => {
    const { user } = await renderExplorer()

    fireEvent.keyDown(window, { key: 'b' })
    fireEvent.keyDown(screen.getByRole('region', { name: 'Timeline events' }), { key: 'b' })
    fireEvent.keyDown(toolbarButton(), { key: 'b' })
    await user.type(screen.getByRole('textbox', { name: /search/i }), 'bb')
    fireEvent.keyDown(rowButton('b'), { key: 'b', ctrlKey: true })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    await user.click(toolbarButton())
    await user.type(field(), 'bob')
    expect(field()).toHaveValue('bob')
  })

  it('Enter saves once, Esc sends nothing, a failure keeps the text', async () => {
    const { user } = await renderExplorer()

    await user.click(toolbarButton())
    await user.type(field(), 'never sent{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(post).not.toHaveBeenCalled()

    await user.click(toolbarButton())
    await user.keyboard('{Enter}')
    expect(post).not.toHaveBeenCalled()
    expect(chip(/Save note/)).toBeDisabled()

    post.mockRejectedValueOnce(new Error('down'))
    await user.type(field(), 'Kept text{Enter}')
    expect(await within(dialog()).findByRole('alert')).toHaveTextContent('Could not save the note')
    expect(field()).toHaveValue('Kept text')

    post.mockClear()
    let finish: (value: unknown) => void = () => {}
    post.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    await user.keyboard('{Enter}{Enter}{Escape}')
    expect(post).toHaveBeenCalledTimes(1)
    // Still open while the server has not answered, and no row has been made up locally.
    expect(chip(/Saving…/)).toBeInTheDocument()
    expect(screen.queryByTestId('timeline-row-note:n1')).not.toBeInTheDocument()
    finish({ status: 201, data: { id: noteRow.id } })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it.each([
    [404, '', 'that post could not be found'],
    [400, { title: 'One or more validation errors occurred.' }, 'did not accept this note'],
    [500, '', 'Could not save the note'],
  ])('shows a %i as an alert and keeps the text', async (status, data, message) => {
    post.mockRejectedValueOnce(
      new AxiosError('refused', 'ERR_BAD_REQUEST', undefined, null, {
        status, data, statusText: '', headers: {}, config: { headers: new AxiosHeaders() },
      }),
    )
    const { user } = await renderExplorer()
    await user.click(rowButton('b'))
    await user.type(field(), 'Still here{Enter}')

    expect(await within(dialog()).findByRole('alert')).toHaveTextContent(message)
    expect(field()).toHaveValue('Still here')
    expect(screen.getByTestId('note-announcer')).not.toHaveTextContent('Note saved')
  })

  it('does not treat a 200 that is not a note as saved', async () => {
    post.mockResolvedValueOnce({ status: 200, data: '<!doctype html>' })
    const { user } = await renderExplorer()
    await user.click(toolbarButton())
    await user.type(field(), 'x{Enter}')
    expect(await within(dialog()).findByRole('alert')).toBeInTheDocument()
  })

  it('posts only category, body, anchor kind and post id, trimmed', async () => {
    const { user } = await renderExplorer()
    await user.click(rowButton('b'))
    await user.type(field(), '  first{Shift>}{Enter}{/Shift}second  ')
    expect(post).not.toHaveBeenCalled()
    await user.keyboard('{Enter}')

    expect(post).toHaveBeenCalledTimes(1)
    expect(post.mock.calls[0]?.[0]).toBe('/evaluation/notes')
    expect(sentBody()).toStrictEqual({
      category: 'observation',
      body: 'first\nsecond',
      anchorKind: 'post',
      anchorPostId: 'b',
    })
  })

  it('posts a moment note with no post id and the category picked by key', async () => {
    const { user } = await renderExplorer()
    await user.click(toolbarButton())

    await user.keyboard('{Alt>}1{/Alt}')
    expect(chip(/STRENGTH/)).toHaveAttribute('aria-pressed', 'true')
    await user.keyboard('{Alt>}3{/Alt}')
    expect(chip(/OBSERVATION/)).toHaveAttribute('aria-pressed', 'true')
    await user.keyboard('{Alt>}2{/Alt}')
    expect(chip(/IMPROVEMENT/)).toHaveAttribute('aria-pressed', 'true')
    // A plain digit in the field is text.
    await user.keyboard('13')
    expect(field()).toHaveValue('13')
    expect(chip(/IMPROVEMENT/)).toHaveAttribute('aria-pressed', 'true')
    // Outside the field it picks.
    chip(/OBSERVATION/).focus()
    await user.keyboard('1')
    expect(chip(/STRENGTH/)).toHaveAttribute('aria-pressed', 'true')
    await user.click(chip(/Save note/))

    expect(sentBody()).toStrictEqual({ category: 'strength', body: '13', anchorKind: 'moment' })
  })

  it('counts characters and refuses more than 500', async () => {
    const { user } = await renderExplorer()
    await user.click(toolbarButton())
    expect(within(dialog()).getByText('0 / 500 characters')).toBeInTheDocument()

    fireEvent.change(field(), { target: { value: `  ${'x'.repeat(500)}  ` } })
    expect(within(dialog()).getByText('500 / 500 characters')).toBeInTheDocument()
    expect(chip(/Save note/)).toBeEnabled()

    fireEvent.change(field(), { target: { value: 'x'.repeat(501) } })
    expect(within(dialog()).getByText('501 / 500 characters (too long)')).toBeInTheDocument()
    expect(chip(/Save note/)).toBeDisabled()
    await user.type(field(), '{Enter}')
    expect(post).not.toHaveBeenCalled()
  })

  it('treats a body with nothing visible as empty', async () => {
    const { user } = await renderExplorer()
    await user.click(toolbarButton())
    fireEvent.change(field(), { target: { value: ' \u200B\uFEFF\u2060\u200E\u00AD\n ' } })

    expect(within(dialog()).getByText('0 / 500 characters')).toBeInTheDocument()
    expect(chip(/Save note/)).toBeDisabled()
    await user.type(field(), '{Enter}')
    expect(post).not.toHaveBeenCalled()
  })

  it('saves a visible character among format characters, trimmed as before', async () => {
    const { user } = await renderExplorer()
    await user.click(toolbarButton())
    fireEvent.change(field(), { target: { value: '  \u200Ba\u00AD  ' } })
    await user.click(chip(/Save note/))

    expect(sentBody()).toMatchObject({ body: '\u200Ba\u00AD' })
  })

  it('keeps typed text when another "Add note" is used', async () => {
    const { user } = await renderExplorer()
    await user.click(rowButton('b'))
    await user.type(field(), 'half a thought')
    await user.click(rowButton('a'))
    expect(field()).toHaveValue('half a thought')
    expect(field()).toHaveFocus()
    expect(dialog()).toHaveAccessibleDescription(/About: Actor b/)
    await user.keyboard('{Escape}')
    expect(rowButton('b')).toHaveFocus()
  })

  it('a saved note shows at once, is not held as new, and is not duplicated by the poll', async () => {
    const { user } = await renderExplorer()
    // Opened from a row, so focus goes back into the list, which holds arrivals.
    await user.click(rowButton('b'))
    await user.type(field(), 'Saved body{Enter}')

    expect(await screen.findByTestId('timeline-row-note:n1')).toBeInTheDocument()
    expect(rowButton('b')).toHaveFocus()
    expect(screen.getByTestId('note-announcer')).toHaveTextContent('Note saved')
    expect(screen.queryByRole('button', { name: /new$/i })).not.toBeInTheDocument()

    // A row only the next read has: once it is announced as waiting, that read has merged.
    items = [row('c', 10), ...items]
    focusManager.setFocused(false)
    focusManager.setFocused(true)
    await user.click(await screen.findByRole('button', { name: '1 new' }))
    expect(screen.getByTestId('timeline-row-c')).toBeInTheDocument()
    expect(screen.getAllByTestId('timeline-row-note:n1')).toHaveLength(1)
    focusManager.setFocused(undefined)
  })

  it('announces "Note saved" when the filters hide the note', async () => {
    get.mockImplementation((_url, config) => {
      const channels = (config?.params as { channel?: string[] }).channel ?? []
      const matching = items.filter(
        item => channels.length === 0 || channels.includes(item.channel),
      )
      return Promise.resolve({ data: page(matching) })
    })
    const { user } = await renderExplorer()
    await user.click(screen.getByRole('button', { name: 'SOCIAL' }))
    await screen.findByTestId('timeline-row-b')
    await user.click(toolbarButton())
    const reads = get.mock.calls.length
    await user.type(field(), 'Saved body{Enter}')

    await waitFor(() => expect(get.mock.calls.length).toBeGreaterThan(reads))
    expect(screen.getByTestId('note-announcer')).toHaveTextContent('Note saved')
    expect(screen.queryByTestId('timeline-row-note:n1')).not.toBeInTheDocument()
  })

  it('a save with no answer warns, re-reads, and shows a note that was saved', async () => {
    post.mockImplementationOnce(() => {
      items = [noteRow, ...items]
      return Promise.reject(new AxiosError('timeout of 20000ms exceeded', 'ECONNABORTED'))
    })
    const { user } = await renderExplorer()
    // From a row, so the list is holding arrivals.
    await user.click(rowButton('b'))
    await user.type(field(), 'Saved body{Enter}')

    expect(await within(dialog()).findByRole('alert')).toHaveTextContent(
      'The note may have been saved. Check the timeline before saving again.',
    )
    expect(await screen.findByTestId('timeline-row-note:n1')).toBeInTheDocument()
    expect(field()).toHaveValue('Saved body')
    // It may be the reader's own note: not announced as a new event.
    expect(screen.getByTestId('timeline-announcer')).not.toHaveTextContent('new event')
  })

  it('shows a note a poll brought in while the unanswered save was waiting', async () => {
    let fail: (reason: unknown) => void = () => {}
    post.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject }))
    const { user } = await renderExplorer()
    // From a row, so the list is holding arrivals.
    await user.click(rowButton('b'))
    await user.type(field(), 'Saved body{Enter}')

    items = [noteRow, ...items]
    focusManager.setFocused(false)
    focusManager.setFocused(true)
    expect(await screen.findByRole('button', { name: '1 new' })).toBeInTheDocument()
    expect(screen.queryByTestId('timeline-row-note:n1')).not.toBeInTheDocument()

    fail(new AxiosError('timeout of 20000ms exceeded', 'ECONNABORTED'))
    expect(await screen.findByTestId('timeline-row-note:n1')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '1 new' })).not.toBeInTheDocument()
    focusManager.setFocused(undefined)
  })

  it('treats a 504 like no answer: may have been saved, and re-reads', async () => {
    post.mockImplementationOnce(() => {
      items = [noteRow, ...items]
      return Promise.reject(new AxiosError('refused', 'ERR_BAD_RESPONSE', undefined, null, {
        status: 504, data: '', statusText: '', headers: {},
        config: { headers: new AxiosHeaders() },
      }))
    })
    const { user } = await renderExplorer()
    await user.click(rowButton('b'))
    await user.type(field(), 'Saved body{Enter}')

    expect(await within(dialog()).findByRole('alert')).toHaveTextContent('may have been saved')
    expect(await screen.findByTestId('timeline-row-note:n1')).toBeInTheDocument()
    expect(field()).toHaveValue('Saved body')
  })

  it('fails, and does not stick on "Saving…", when the browser is offline', async () => {
    post.mockRejectedValueOnce(new AxiosError('Network Error', 'ERR_NETWORK'))
    const { user } = await renderExplorer()
    await user.click(toolbarButton())
    await user.type(field(), 'offline')
    onlineManager.setOnline(false)
    try {
      await user.keyboard('{Enter}')
      expect(await within(dialog()).findByRole('alert')).toHaveTextContent('may have been saved')
      await user.keyboard('{Escape}')
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    } finally {
      onlineManager.setOnline(true)
    }
  })

  it('a late success leaves focus where the user has moved to', async () => {
    let finish: (value: unknown) => void = () => {}
    post.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const { user } = await renderExplorer()
    await user.click(toolbarButton())
    await user.type(field(), 'x{Enter}')
    const search = screen.getByRole('textbox', { name: /search/i })
    await user.click(search)
    finish({ status: 201, data: { id: noteRow.id } })

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(search).toHaveFocus()
  })

  it('labels a takedown row without the removal time', async () => {
    items = [row('t', 5, { kind: 'takedown', personaHandle: 'bee' }), row('b', 2)]
    const { user } = await renderExplorer()
    await user.click(rowButton('t'))
    expect(dialog()).toHaveAccessibleDescription("About: @bee's post (taken down)")
  })

  it('words a 404 on a moment note neutrally', async () => {
    post.mockRejectedValueOnce(
      new AxiosError('refused', 'ERR_BAD_REQUEST', undefined, null, {
        status: 404, data: '', statusText: '', headers: {},
        config: { headers: new AxiosHeaders() },
      }),
    )
    const { user } = await renderExplorer()
    await user.click(toolbarButton())
    await user.type(field(), 'x{Enter}')
    const alert = await within(dialog()).findByRole('alert')
    expect(alert).toHaveTextContent('Could not save the note')
    expect(alert).not.toHaveTextContent('post')
  })

  it('never shows two popovers in the mock dashboard', async () => {
    const tools: TimelineMockTools = {
      storyline: { value: 'All', onChange: vi.fn() },
      onBookmark: vi.fn(),
      onViewInSitu: vi.fn(),
      annotationOpen: false,
      closeAnnotation: vi.fn(),
    }
    const client = new QueryClient()
    const ui = (annotationOpen: boolean) => (
      <QueryClientProvider client={client}>
        <ThemeProvider theme={cobraTheme}>
          <TimelineExplorer mockTools={{ ...tools, annotationOpen }} />
        </ThemeProvider>
      </QueryClientProvider>
    )
    const view = render(ui(false))
    await screen.findByTestId('timeline-row-b')
    const user = userEvent.setup()

    await user.click(toolbarButton())
    expect(tools.closeAnnotation).toHaveBeenCalled()
    expect(dialog()).toBeInTheDocument()
    view.rerender(ui(true))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('a read already in flight at save time does not lose the note', async () => {
    const { user } = await renderExplorer()
    await user.click(toolbarButton())
    await user.type(field(), 'x')
    let finishStale: (value: unknown) => void = () => {}
    const stale = page(items)
    get.mockImplementationOnce(() => new Promise(resolve => { finishStale = resolve }))
    focusManager.setFocused(false)
    focusManager.setFocused(true)

    await user.type(field(), '{Enter}')
    expect(await screen.findByTestId('timeline-row-note:n1')).toBeInTheDocument()
    finishStale({ data: stale })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(screen.getByTestId('timeline-row-note:n1')).toBeInTheDocument()
    focusManager.setFocused(undefined)
  })

  it('is keyboard operable and returns focus', async () => {
    const { user } = await renderExplorer()

    toolbarButton().focus()
    await user.keyboard('{Enter}')
    expect(field()).toHaveFocus()
    expect(await seriousAxeViolations(document.body)).toEqual([])
    await user.tab()
    expect(chip(/STRENGTH/)).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(chip(/STRENGTH/)).toHaveAttribute('aria-pressed', 'true')
    chip(/Cancel/).focus()
    await user.keyboard('{Enter}')
    expect(toolbarButton()).toHaveFocus()

    rowButton('a').focus()
    await user.keyboard('b')
    await user.keyboard('{Escape}')
    expect(rowButton('a')).toHaveFocus()

    await user.keyboard('{Enter}')
    await user.type(field(), 'done{Enter}')
    await waitFor(() => expect(rowButton('a')).toHaveFocus())
  }, 60_000)
})
