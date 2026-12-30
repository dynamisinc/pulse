import { createHash } from 'node:crypto'
import { ThemeProvider } from '@mui/material/styles'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AxiosError } from 'axios'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/core/services/api'
import { cobraTheme } from '@/theme/cobraTheme'
import { readPendingWorkAccountSignIn } from '../services/workAccountService'
import { WorkAccountButtons } from './WorkAccountButtons'

vi.mock('@/core/config/mockData', () => ({ USE_MOCK_DATA: false }))
vi.mock('@/core/services/api', () => ({ api: { get: vi.fn(), post: vi.fn() } }))

const renderButtons = (orgSlug?: string) => render(
  <QueryClientProvider client={new QueryClient()}>
    <ThemeProvider theme={cobraTheme}>
      <WorkAccountButtons orgSlug={orgSlug} />
    </ThemeProvider>
  </QueryClientProvider>,
)

describe('WorkAccountButtons', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    sessionStorage.clear()
    vi.mocked(api.get).mockResolvedValue({ data: [{ key: 'microsoft', displayName: 'Microsoft' }] })
  })

  it('shows nothing where the server offers nothing', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: [] })
    const { container } = renderButtons()
    await waitFor(() => expect(api.get).toHaveBeenCalledWith(
      '/auth/sso/methods', { _pulseSkipAuthAttach: true }))
    expect(container).toBeEmptyDOMElement()
  })

  it('sends only the hash of the value it keeps, and remembers the organization address', async () => {
    vi.mocked(api.post).mockResolvedValue({ data: { url: '#identity-provider' } })
    renderButtons('riverton')

    await userEvent.click(await screen.findByRole('button', { name: 'Sign in with Microsoft' }))
    await waitFor(() => expect(readPendingWorkAccountSignIn()).not.toBeNull())

    const pending = readPendingWorkAccountSignIn()
    const verifier = pending?.verifier ?? ''
    expect(pending?.orgSlug).toBe('riverton')
    expect(verifier).toMatch(/^[\w-]{43}$/)
    expect(api.post).toHaveBeenCalledExactlyOnceWith('/auth/sso/start', {
      provider: 'microsoft',
      challenge: createHash('sha256').update(verifier).digest('base64url'),
    }, { _pulseSkipAuthAttach: true })
    await waitFor(() => expect(window.location.hash).toBe('#identity-provider'))
  })

  it('says so when the identity provider does not answer, and keeps nothing', async () => {
    vi.mocked(api.post).mockRejectedValue(new AxiosError('down'))
    renderButtons()

    await userEvent.click(await screen.findByRole('button', { name: 'Sign in with Microsoft' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('not answering')
    expect(readPendingWorkAccountSignIn()).toBeNull()
  })
})
