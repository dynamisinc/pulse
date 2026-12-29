/** engine-content-seed story 04: staff type the scenario live AI plays. */
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ThemeProvider } from '@mui/material/styles'
import { AxiosError, type AxiosResponse } from 'axios'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cobraTheme } from '@/theme/cobraTheme'
import { api } from '@/core/services/api'
import { seriousAxeViolations } from '@/test/axe'
import { ScenarioPanel } from './ScenarioPanel'
import type { Scenario } from './scenarioService'

const role = vi.hoisted(() => ({ canEdit: true }))
vi.mock('@/core/services/api', () => ({ api: { get: vi.fn(), put: vi.fn() } }))
vi.mock('@/core/auth', () => ({ usePermissions: () => ({ can: () => role.canEdit }) }))

const get = vi.mocked(api.get)
const put = vi.mocked(api.put)

const EMPTY: Scenario = {
  saved: false,
  isStarter: false,
  situation: '',
  concern: '',
  expectation: '',
  hashtag: '',
  responseWindowMinutes: 15,
  pace: 'standard',
  running: false,
  held: false,
  exerciseLive: false,
  castCount: 4,
}
const STORED: Scenario = {
  ...EMPTY,
  saved: true,
  situation: 'Hurricane Odell came ashore.',
  concern: 'Is the hospital open?',
  expectation: 'Say which hospitals are open.',
  hashtag: '#Odell',
}

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <ThemeProvider theme={cobraTheme}><ScenarioPanel /></ThemeProvider>
    </QueryClientProvider>,
  )
}

const failure = (status: number, data?: unknown) =>
  new AxiosError('no', undefined, undefined, undefined, { status, data } as AxiosResponse)

/** The scenario answer; the live-AI switch above the form reads its own route. */
const serve = (scenario: unknown, enabled = true, available = true) => get.mockImplementation(url => Promise.resolve({
  data: url === '/staff/live-ai' ? { enabled, available, allowedByOwner: true } : scenario,
}))

const field = (name: RegExp) => screen.findByRole('textbox', { name })
const saveButton = () => screen.getByRole('button', { name: 'Save scenario' })

beforeEach(() => {
  role.canEdit = true
  get.mockReset()
  put.mockReset()
})

describe('ScenarioPanel', () => {
  it('saves what staff typed and says when the AI will play it', async () => {
    serve({ ...EMPTY, hashtag: null })
    put.mockResolvedValue({ data: STORED })
    const { container } = renderPanel()
    const user = userEvent.setup()

    expect(await screen.findByText(/No scenario yet/)).toBeInTheDocument()
    expect(saveButton()).toBeDisabled()
    await user.type(await field(/What has happened/), 'Hurricane Odell came ashore.')
    await user.type(await field(/worried about/), 'Is the hospital open?')
    await user.type(await field(/officials should say/), 'Say which hospitals are open.')
    await user.type(await field(/Hashtag/), 'Odell')
    await user.click(saveButton())

    expect(await screen.findByText('Scenario saved.')).toBeInTheDocument()
    expect(put.mock.calls[0]?.[0]).toBe('/staff/scenario')
    expect(put.mock.calls[0]?.[1]).toEqual({
      situation: 'Hurricane Odell came ashore.',
      concern: 'Is the hospital open?',
      expectation: 'Say which hospitals are open.',
      hashtag: 'Odell',
      responseWindowMinutes: 15,
      pace: 'standard',
    })
    expect(screen.getByText(/as 4 personas, when the exercise goes live/)).toBeInTheDocument()
    expect(await field(/Hashtag/)).toHaveValue('#Odell')
    expect(await seriousAxeViolations(container)).toEqual([])
  })

  it.each([
    ['running', { running: true, exerciseLive: true }, /playing this scenario now, as 4 personas/],
    ['held', { running: true, held: true, exerciseLive: true }, /paused or stopped/],
    ['no cast', { castCount: 0 }, /add at least one persona to the AI cast/],
    ['the sample', { isStarter: true }, /built-in sample/],
    ['live, not running', { exerciseLive: true }, /Save it to start/],
  ])('says in words: %s', async (_, part, words) => {
    serve({ ...STORED, ...part })
    renderPanel()
    expect(await screen.findByText(words)).toBeInTheDocument()
  })

  it('does not claim the AI is playing while live AI is off', async () => {
    serve({ ...STORED, running: true, exerciseLive: true }, false)
    renderPanel()
    expect(await screen.findByText(/Live AI is off for this exercise/)).toBeInTheDocument()
    expect(screen.queryByText(/playing this scenario now/)).not.toBeInTheDocument()
  })

  it('says the scenario is not used while the server has no live AI', async () => {
    serve({ ...STORED, running: true, exerciseLive: true }, true, false)
    renderPanel()
    expect(await screen.findByText(/not set up on this server/)).toBeInTheDocument()
    expect(screen.queryByText(/playing this scenario now/)).not.toBeInTheDocument()
  })

  it('warns that old drafts wait when the exercise is live', async () => {
    serve({ ...STORED, exerciseLive: true, running: true })
    renderPanel()
    expect(await screen.findByText(/drafts already waiting/)).toBeInTheDocument()
  })

  it.each([
    [failure(400, 'Hashtag must be one word.'), 'Hashtag must be one word.'],
    [failure(403), 'Your role cannot change the scenario.'],
    [failure(503), /could not confirm the save. Your text is still here/],
  ])('keeps the typed text when a save fails (%#)', async (error, words) => {
    serve(STORED)
    put.mockRejectedValue(error)
    renderPanel()
    const user = userEvent.setup()
    await user.type(await field(/Hashtag/), 'x')
    await user.click(saveButton())

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(words))
    expect(await field(/Hashtag/)).toHaveValue('#Odellx')
    expect(screen.getByText('Not saved yet')).toBeInTheDocument()
  })

  it('is read-only for a role that may not author content', async () => {
    role.canEdit = false
    serve(STORED)
    renderPanel()
    expect(await field(/What has happened/)).toBeDisabled()
    expect(saveButton()).toBeDisabled()
  })

  it('shows an error, never a guess, for a malformed answer', async () => {
    serve({ saved: true })
    renderPanel()
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be loaded')
  })
})
