import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ThemeProvider } from '@mui/material/styles'
import { cobraTheme } from '@/theme/cobraTheme'
import { CadenceLinkButton } from './CadenceLinkButton'
import * as service from './cadenceLinkService'

vi.mock('./cadenceLinkService')
vi.mock('@/core/exerciseContext', () => ({ useExerciseContext: () => ({ exerciseId: 'ex-1' }) }))

const OFF = {
  enabled: false, linked: false, createdAt: null, createdByName: null, lastUsedAt: null,
}
const UNLINKED = { ...OFF, enabled: true }
const LINKED = {
  ...UNLINKED, linked: true, createdAt: '2026-12-23T15:00:00Z', createdByName: 'Casey Controller',
}

function renderButton() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <ThemeProvider theme={cobraTheme}>
      <QueryClientProvider client={queryClient}>
        <CadenceLinkButton />
      </QueryClientProvider>
    </ThemeProvider>,
  )
  return queryClient
}

describe('CadenceLinkButton', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  it('shows nothing while the feature is off', async () => {
    vi.mocked(service.getCadenceLink).mockResolvedValue(OFF)
    renderButton()
    await waitFor(() => expect(service.getCadenceLink).toHaveBeenCalled())
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('makes a key, shows it once and keeps it out of the query cache', async () => {
    vi.mocked(service.getCadenceLink).mockResolvedValueOnce(UNLINKED).mockResolvedValue(LINKED)
    vi.mocked(service.createCadenceKey).mockResolvedValue('SECRET-KEY')
    const user = userEvent.setup()
    const queryClient = renderButton()

    await user.click(await screen.findByRole('button', { name: 'Connect Cadence' }))
    await user.click(screen.getByRole('button', { name: 'Make a key' }))

    expect(await screen.findByDisplayValue('SECRET-KEY')).toBeInTheDocument()
    expect(await screen.findByText(/Casey Controller/)).toBeInTheDocument()
    expect(JSON.stringify(queryClient.getQueryCache().getAll().map(q => q.state.data)))
      .not.toContain('SECRET-KEY')

    await user.click(screen.getByRole('button', { name: 'Close' }))
    await user.click(await screen.findByRole('button', { name: /Manage the connection/ }))
    expect(screen.queryByDisplayValue('SECRET-KEY')).not.toBeInTheDocument()
  })

  it('stays open until the key has arrived', async () => {
    vi.mocked(service.getCadenceLink).mockResolvedValue(LINKED)
    let arrive: (key: string) => void = () => {}
    vi.mocked(service.createCadenceKey).mockReturnValue(new Promise(resolve => { arrive = resolve }))
    const user = userEvent.setup()
    renderButton()

    await user.click(await screen.findByRole('button', { name: /Manage the connection/ }))
    await user.click(screen.getByRole('button', { name: 'Make a new key' }))
    await user.click(screen.getByRole('button', { name: 'Close' }))
    arrive('SECRET-KEY')

    expect(await screen.findByDisplayValue('SECRET-KEY')).toBeInTheDocument()
  })

  it('disconnects', async () => {
    vi.mocked(service.getCadenceLink).mockResolvedValueOnce(LINKED).mockResolvedValue(UNLINKED)
    vi.mocked(service.revokeCadenceKey).mockResolvedValue()
    const user = userEvent.setup()
    renderButton()

    await user.click(await screen.findByRole('button', { name: /Manage the connection/ }))
    await user.click(screen.getByRole('button', { name: 'Disconnect' }))

    expect(service.revokeCadenceKey).toHaveBeenCalledTimes(1)
    const dialog = screen.getByRole('dialog')
    expect(await within(dialog).findByText('Not connected.')).toBeInTheDocument()
    expect(within(dialog).getByRole('status')).toHaveTextContent('Disconnected')
  })

  it('says so when a key cannot be made', async () => {
    vi.mocked(service.getCadenceLink).mockResolvedValue(UNLINKED)
    vi.mocked(service.createCadenceKey).mockRejectedValue(new Error('nope'))
    const user = userEvent.setup()
    renderButton()

    await user.click(await screen.findByRole('button', { name: 'Connect Cadence' }))
    await user.click(screen.getByRole('button', { name: 'Make a key' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('That did not work')
  })
})
