/** easy-login story 15: the staff group-link panel on the mock transport. */
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ThemeProvider } from '@mui/material/styles'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cobraTheme } from '@/theme/cobraTheme'
import { useExerciseContext, type ExerciseScope } from '@/core/exerciseContext'
import { copyToClipboard } from '../shared/copyToClipboard'
import { GroupLinkPanel } from './GroupLinkPanel'
import { groupLinkMockControls as mock } from './groupLinkMocks'
import { parseGroupLinkStatus } from './groupLinkService'

vi.mock('@/core/exerciseContext', () => ({ useExerciseContext: vi.fn() }))
vi.mock('../shared/copyToClipboard', () => ({ copyToClipboard: vi.fn() }))

beforeEach(() => {
  mock.reset()
  vi.mocked(copyToClipboard).mockResolvedValue(true)
  vi.mocked(useExerciseContext).mockReturnValue({
    exerciseId: 'ex-1', timeZone: 'America/New_York',
  } as ExerciseScope)
})

function show() {
  const client = new QueryClient()
  const view = render(
    <QueryClientProvider client={client}>
      <ThemeProvider theme={cobraTheme}><GroupLinkPanel /></ThemeProvider>
    </QueryClientProvider>,
  )
  return { client, ...view }
}

const urlField = () => screen.findByLabelText('Link to share')

describe('GroupLinkPanel', () => {
  it('shows nothing where group links are switched off', async () => {
    mock.setStatus({ enabled: false })
    const { client, container } = show()
    await waitFor(() => expect(client.isFetching()).toBe(0))
    expect(container).toBeEmptyDOMElement()
  })

  it('creates the link, then copies it and shows its QR code', async () => {
    show()
    await userEvent.click(await screen.findByRole('button', { name: 'Create group link' }))

    const url = (await urlField() as HTMLInputElement).value
    expect(url).toMatch(/\/join\/guest\/demo-/)
    expect(screen.getByTestId('group-link-count')).toHaveTextContent('0 of 60 joined')

    await userEvent.click(screen.getByRole('button', { name: 'Copy link' }))
    expect(copyToClipboard).toHaveBeenCalledWith(url)
    expect(await screen.findByText(/Link copied/)).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Show QR code' }))
    expect(screen.getByRole('img', { name: 'QR code for the group link' })).toBeInTheDocument()
  })

  it('says so when the browser will not copy', async () => {
    mock.setLink({})
    vi.mocked(copyToClipboard).mockResolvedValue(false)
    show()
    await userEvent.click(await screen.findByRole('button', { name: 'Copy link' }))
    expect(await screen.findByText(/The link is selected/)).toBeInTheDocument()
  })

  it('changes the limit within its bounds', async () => {
    mock.setLink({ joinedCount: 12 })
    show()
    const limit = await screen.findByLabelText('Limit')
    await userEvent.clear(limit)
    await userEvent.type(limit, '201')
    expect(screen.getByRole('button', { name: 'Save limit' })).toBeDisabled()
    expect(screen.getByText('1 to 200')).toBeInTheDocument()
    await userEvent.clear(limit)
    await userEvent.type(limit, '80{Enter}')
    await waitFor(() =>
      expect(screen.getByTestId('group-link-count')).toHaveTextContent('12 of 80 joined'))
    expect(screen.queryByRole('button', { name: 'Save limit' })).not.toBeInTheDocument()
  })

  it('closes after asking, and reopens', async () => {
    mock.setLink({})
    show()
    await userEvent.click(await screen.findByRole('button', { name: 'Close link' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('People already in stay in')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close link' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Reopen link' }))
    expect(await screen.findByText('Open.')).toBeInTheDocument()
  })

  it('replaces the address after asking', async () => {
    mock.setLink({})
    show()
    const before = (await urlField() as HTMLInputElement).value
    await userEvent.click(screen.getByRole('button', { name: 'Replace link' }))
    const dialog = await screen.findByRole('alertdialog')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Replace link' }))
    await waitFor(async () => expect(await urlField()).not.toHaveValue(before))
  })

  it.each([
    ['full', { joinedCount: 60 }, {}, /Full/],
    ['expired', { state: 'expired' as const }, {}, /Expired/],
    ['not staged', {}, { exerciseBlock: 'notOpenYet' as const }, /Not working yet/],
    ['ended', {}, { exerciseBlock: 'ended' as const }, /The exercise has ended/],
  ])('says in words that the link is %s', async (_name, link, status, words) => {
    mock.setLink(link)
    mock.setStatus(status)
    show()
    expect(await screen.findByText(words)).toBeInTheDocument()
  })

  it('shows a failure and keeps the link on screen', async () => {
    mock.setLink({})
    show()
    await userEvent.click(await screen.findByRole('button', { name: 'Close link' }))
    mock.failNext(403)
    await userEvent.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Close link' }))
    expect(await screen.findByText(/Only a controller or planner/)).toBeInTheDocument()
    expect(await urlField()).toBeInTheDocument()
  })
})

describe('parseGroupLinkStatus', () => {
  it('refuses anything that is not the contract', () => {
    for (const bad of ['<html>', null, {}, { enabled: true, link: { state: 'odd' } }]) {
      expect(parseGroupLinkStatus(bad)).toBeNull()
    }
    expect(parseGroupLinkStatus({ enabled: false, joinLinksAvailable: true, link: null }))
      .toMatchObject({ enabled: false, link: undefined })
  })
})
