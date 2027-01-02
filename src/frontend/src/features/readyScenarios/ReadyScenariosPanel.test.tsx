/** exercise-build-golive story 13: a planner loads a ready-made scenario. */
import { render, renderHook, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ThemeProvider } from '@mui/material/styles'
import { AxiosError, type AxiosResponse } from 'axios'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cobraTheme } from '@/theme/cobraTheme'
import { api } from '@/core/services/api'
import { useStaffPersonas } from '@/features/personas'
import { seriousAxeViolations } from '@/test/axe'
import { ReadyScenariosPanel } from './ReadyScenariosPanel'
import type { ReadyScenario, ReadyScenarioList, ReadyScenarioLoaded } from './readyScenarioService'

vi.mock('@/core/services/api', () => ({ api: { get: vi.fn(), post: vi.fn() } }))
vi.mock('@/core/config/mockData', () => ({ USE_MOCK_DATA: false }))

const get = vi.mocked(api.get)
const post = vi.mocked(api.post)

const scenario = (key: string, name: string): ReadyScenario => ({
  key,
  name,
  theme: 'Cyberattack',
  place: 'Larkmoor County',
  summary: 'An electric cooperative is locked out.',
  personaCount: 15,
  postCount: 10,
  publishedStoryCount: 2,
  draftHeadlines: ['Breaking headline', 'Follow-up headline'],
})
const LIST: ReadyScenarioList = {
  canLoad: true,
  loadedKey: null,
  scenarios: [
    scenario('dark-switch', 'Operation Dark Switch'),
    scenario('red-signal', 'Operation Red Signal'),
  ],
}
const LOADED: ReadyScenarioLoaded = {
  key: 'dark-switch',
  personasAdded: 15,
  personasKept: 0,
  postsAdded: 10,
  storiesPublished: 2,
  storiesDrafted: 2,
  aiScenarioSet: true,
}

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  const view = render(
    <QueryClientProvider client={client}>
      <ThemeProvider theme={cobraTheme}><ReadyScenariosPanel /></ThemeProvider>
    </QueryClientProvider>,
  )
  return { ...view, invalidate }
}

async function confirmLoad(name = 'Load scenario: Operation Dark Switch') {
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name }))
  const dialog = await screen.findByRole('alertdialog')
  await user.click(within(dialog).getByRole('button', { name: 'Load scenario' }))
}

describe('ReadyScenariosPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    get.mockResolvedValue({ data: LIST })
  })

  it('asks first, loads, and says what was added', async () => {
    get.mockResolvedValueOnce({ data: LIST })
      .mockResolvedValue({ data: { ...LIST, loadedKey: 'dark-switch' } })
    post.mockResolvedValue({ data: LOADED })
    const { invalidate } = renderPanel()

    await userEvent.click(await screen.findByRole('button', { name: 'Load scenario: Operation Dark Switch' }))
    expect(post).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Load scenario' }))

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(
      'Added 15 accounts, 10 posts, 2 published stories and 2 draft stories.',
    ))
    expect(post).toHaveBeenCalledWith('/staff/ready-scenarios/dark-switch/load', undefined, undefined)
    expect(invalidate).toHaveBeenCalledWith()
    // The loaded one can be finished or repeated; the other one no longer fits here.
    await waitFor(() => expect(
      screen.getByRole('button', { name: 'Load again: Operation Dark Switch' }),
    ).toHaveFocus())
    expect(screen.queryByRole('button', { name: 'Load scenario: Operation Red Signal' })).not.toBeInTheDocument()
    expect(screen.getByText('Breaking headline')).toBeInTheDocument()
  })

  it('makes the persona lists already on the page read again', async () => {
    post.mockResolvedValue({ data: LOADED })
    renderPanel()
    const list = renderHook(() => useStaffPersonas())
    await waitFor(() => expect(list.result.current.loading).toBe(false))
    const personaReads = () => get.mock.calls.filter(([url]) => url.includes('personas')).length
    const before = personaReads()
    expect(before).toBeGreaterThan(0)

    await confirmLoad()

    await waitFor(() => expect(personaReads()).toBeGreaterThan(before))
  })

  it('says so when a repeat added nothing and an own AI scenario was kept', async () => {
    get.mockResolvedValue({ data: { ...LIST, loadedKey: 'dark-switch' } })
    post.mockResolvedValue({ data: {
      ...LOADED, personasAdded: 0, personasKept: 15, postsAdded: 0,
      storiesPublished: 0, storiesDrafted: 0, aiScenarioSet: false,
    } })
    renderPanel()

    await confirmLoad('Load again: Operation Dark Switch')

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(
      'Everything was already here, so nothing was added. This exercise already had its own AI scenario',
    ))
  })

  it('shows the server’s reason when it refuses', async () => {
    post.mockRejectedValue(new AxiosError('no', undefined, undefined, undefined, {
      status: 409, data: { detail: 'This exercise already has Operation Red Signal.' },
    } as AxiosResponse))
    renderPanel()

    await confirmLoad()

    expect(await screen.findByRole('alert')).toHaveTextContent('already has Operation Red Signal')
  })

  it('offers no load once the exercise is past setup', async () => {
    get.mockResolvedValue({ data: { ...LIST, canLoad: false } })
    renderPanel()

    expect(await screen.findByText(/only be loaded while the exercise is being built/)).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('has no serious accessibility violations, with a scenario loaded', async () => {
    get.mockResolvedValue({ data: { ...LIST, loadedKey: 'dark-switch' } })
    const { container } = renderPanel()
    await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(2))

    expect(await seriousAxeViolations(container)).toEqual([])
  })
})
