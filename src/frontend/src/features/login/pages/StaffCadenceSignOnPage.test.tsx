import { StrictMode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AxiosError, type AxiosResponse } from 'axios'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getAccessToken } from '@/core/auth/tokenStore'
import { api } from '@/core/services/api'
import { completeSignIn } from '../completeSignIn'
import { StaffCadenceSignOnPage } from './StaffCadenceSignOnPage'

vi.mock('@/core/services/api', () => ({ api: { post: vi.fn() } }))
vi.mock('@/core/auth/tokenStore', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/auth/tokenStore')>()),
  getAccessToken: vi.fn(),
}))
vi.mock('../completeSignIn', () => ({ completeSignIn: vi.fn(), SIGNED_IN_PATH: '/' }))

const mockPost = vi.mocked(api.post)
const mockComplete = vi.mocked(completeSignIn)
const ENVELOPE = { data: { token: 'access', refreshToken: 'refresh', session: {} } }

function httpError(status: number): AxiosError {
  const error = new AxiosError('failed')
  error.response = { status } as AxiosResponse
  return error
}

function renderPage(hash = '#one-time-code') {
  window.history.replaceState(null, '', `/staff/sign-on${hash}`)
  return render(
    <StrictMode>
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <StaffCadenceSignOnPage />
        </MemoryRouter>
      </QueryClientProvider>
    </StrictMode>,
  )
}

describe('StaffCadenceSignOnPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getAccessToken).mockReturnValue(null)
  })

  it('exchanges the code once, in the body, with the address already cleaned', async () => {
    let addressDuringRequest = ''
    mockPost.mockImplementation(() => {
      addressDuringRequest = window.location.href
      return Promise.resolve(ENVELOPE)
    })
    renderPage()

    await waitFor(() => expect(mockComplete).toHaveBeenCalledTimes(1))
    expect(mockPost).toHaveBeenCalledTimes(1)
    expect(mockPost).toHaveBeenCalledWith(
      '/auth/staff/cadence',
      { code: 'one-time-code' },
      { _pulseSkipAuthAttach: true },
    )
    expect(addressDuringRequest).not.toContain('one-time-code')
    expect(mockComplete).toHaveBeenCalledWith(
      { token: 'access', refreshToken: 'refresh' },
      expect.objectContaining({ persist: false }),
    )
  })

  it('announces a refused code and offers the staff sign-in', async () => {
    mockPost.mockRejectedValue(httpError(401))
    renderPage()

    const heading = await screen.findByRole('heading', { name: 'Pulse could not sign you in' })
    await waitFor(() => expect(heading).toHaveFocus())
    expect(screen.getByRole('alert')).toHaveTextContent(/expired or was already used/)
    expect(screen.getByRole('link', { name: 'Go to staff sign-in' }))
      .toHaveAttribute('href', '/staff/login')
    expect(mockComplete).not.toHaveBeenCalled()
  })

  it('shows the refusal, and sends nothing, when the address has no code', () => {
    renderPage('')
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(mockPost).not.toHaveBeenCalled()
  })

  it('keeps the code for a retry when the server cannot be reached', async () => {
    mockPost.mockRejectedValueOnce(new AxiosError('Network Error')).mockResolvedValueOnce(ENVELOPE)
    renderPage()

    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(mockComplete).toHaveBeenCalledTimes(1))
    expect(mockPost.mock.calls[1]?.[1]).toEqual({ code: 'one-time-code' })
  })

  it('tells someone who tried too often to wait', async () => {
    mockPost.mockRejectedValue(httpError(429))
    renderPage()
    expect(await screen.findByRole('alert')).toHaveTextContent(/Wait a minute/)
  })

  it('asks before replacing a sign-in that is already there', async () => {
    vi.mocked(getAccessToken).mockReturnValue('someone-else')
    mockPost.mockResolvedValue(ENVELOPE)
    renderPage()

    expect(screen.getByRole('heading', { name: 'Replace the current sign-in?' })).toHaveFocus()
    expect(screen.getByRole('link', { name: 'Keep the current sign-in' }))
      .toHaveAttribute('href', '/')
    expect(mockPost).not.toHaveBeenCalled()

    await userEvent.click(screen.getByRole('button', { name: 'Continue' }))
    await waitFor(() => expect(mockComplete).toHaveBeenCalledTimes(1))
  })
})
