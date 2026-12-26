/** autonomy-safety story 08: the live-AI switch, in both scopes. */
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ThemeProvider } from '@mui/material/styles'
import { AxiosError, type AxiosResponse } from 'axios'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cobraTheme } from '@/theme/cobraTheme'
import { api } from '@/core/services/api'
import { LiveAiPanel } from './LiveAiPanel'
import type { LiveAiScope } from './liveAiService'

vi.mock('@/core/services/api', () => ({ api: { get: vi.fn(), put: vi.fn() } }))

const get = vi.mocked(api.get)
const put = vi.mocked(api.put)

function renderPanel(scope: LiveAiScope) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <ThemeProvider theme={cobraTheme}><LiveAiPanel scope={scope} /></ThemeProvider>
    </QueryClientProvider>,
  )
}

const failure = (status: number) =>
  new AxiosError('no', undefined, undefined, undefined, { status } as AxiosResponse)

beforeEach(() => {
  get.mockReset()
  put.mockReset()
})

describe('LiveAiPanel', () => {
  it('turns the organization on in one click and shows the server’s answer', async () => {
    get.mockResolvedValue({ data: { enabled: false, available: true } })
    put.mockResolvedValue({ data: { enabled: true, available: true } })
    renderPanel('organization')

    const control = await screen.findByRole('switch', { name: 'Allow live AI in this organization' })
    expect(control).not.toBeChecked()
    expect(control).toHaveAccessibleDescription(/Live AI is off. The engine drafts nothing/)
    await userEvent.click(control)

    expect(await screen.findByText(/on for every exercise that has not turned it off/)).toBeVisible()
    expect(control).toBeChecked()
    expect(put.mock.calls[0]?.slice(0, 2)).toEqual(['/org/live-ai', { enabled: true }])
  })

  it('turns one exercise off', async () => {
    get.mockResolvedValue({ data: { enabled: true, available: true, allowedByOwner: true } })
    put.mockResolvedValue({ data: { enabled: false, available: true, allowedByOwner: true } })
    renderPanel('exercise')

    await userEvent.click(await screen.findByRole('switch', { name: 'Use live AI in this exercise' }))

    expect(await screen.findByText(/drafts nothing in this exercise/)).toBeVisible()
    expect(put.mock.calls[0]?.slice(0, 2)).toEqual(['/staff/live-ai', { enabled: false }])
  })

  it('says when the organization is what holds an exercise off', async () => {
    get.mockResolvedValue({ data: { enabled: true, available: true, allowedByOwner: false } })
    renderPanel('exercise')
    expect(await screen.findByText(/off for your whole organization/)).toBeVisible()
  })

  it('says when this server has no live AI at all', async () => {
    get.mockResolvedValue({ data: { enabled: true, available: false } })
    renderPanel('organization')
    expect(await screen.findByText(/not set up on this server/)).toBeVisible()
  })

  it('puts the switch back and explains when a change is refused', async () => {
    get.mockResolvedValue({ data: { enabled: false, available: true } })
    put.mockRejectedValue(failure(403))
    renderPanel('organization')
    const control = await screen.findByRole('switch')
    await userEvent.click(control)
    expect(await screen.findByRole('alert'))
      .toHaveTextContent('Your role cannot change this setting.')
    await waitFor(() => expect(control).not.toBeChecked())
  })

  it('never guesses a state from a malformed answer', async () => {
    get.mockResolvedValue({ data: { available: true } })
    renderPanel('organization')
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not be loaded/)
    expect(screen.queryByRole('switch')).not.toBeInTheDocument()
  })
})
