/**
 * ParticipantForgotPasswordPage tests (story 21, #576; decision 6): ONE confirmation for 2xx and
 * every 4xx except 429, "ask your exercise controller" fallback, 429 copy, retry copy, no link
 * ever rendered, no exercise name. `@/core/services/api` is mocked.
 */
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { AxiosError, type AxiosResponse } from 'axios'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/core/services/api'
import {
  PARTICIPANT_FORGOT_CONFIRMATION,
  PARTICIPANT_FORGOT_FALLBACK,
  ParticipantForgotPasswordPage,
} from './ParticipantForgotPasswordPage'

vi.mock('@/core/services/api', () => ({ api: { post: vi.fn() } }))
vi.mock('@/core/config/mockData', () => ({ USE_MOCK_DATA: false }))

const mockPost = vi.mocked(api.post)

function httpError(status: number): AxiosError {
  const error = new AxiosError('failed')
  error.response = { status, data: { error: 'server-detail' } } as AxiosResponse
  return error
}

function renderPage() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/forgot']}>
        <ParticipantForgotPasswordPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

async function send(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText('Email'), 'dana@example.test')
  await user.click(screen.getByRole('button', { name: 'Send reset link' }))
}

beforeEach(() => vi.clearAllMocks())

describe('ParticipantForgotPasswordPage', () => {
  it('has a labelled, focused email field in a post form and a real link back to sign-in', () => {
    renderPage()
    expect(screen.getByLabelText('Email')).toHaveFocus()
    expect(screen.getByRole('form', { name: 'Forgot password' })).toHaveAttribute('method', 'post')
    expect(screen.getByRole('link', { name: 'Back to sign-in' })).toHaveAttribute('href', '/login')
  })

  it('202 shows the uniform confirmation with the exercise-controller fallback', async () => {
    mockPost.mockResolvedValue({ status: 202, data: '' })
    const user = userEvent.setup()
    renderPage()
    await send(user)
    const heading = await screen.findByRole('heading', { name: 'Check your email' })
    await waitFor(() => expect(heading).toHaveFocus())
    const confirmation = screen.getByTestId('participant-forgot-confirmation')
    expect(confirmation).toHaveTextContent(PARTICIPANT_FORGOT_CONFIRMATION)
    expect(confirmation).toHaveTextContent(PARTICIPANT_FORGOT_FALLBACK)
    expect(confirmation).toHaveTextContent('ask your exercise controller for a reset link')
    expect(confirmation).not.toHaveTextContent(/organization admin/i)
    expect(mockPost).toHaveBeenCalledWith(
      '/auth/participant/password/forgot',
      { email: 'dana@example.test' },
      { _pulseSkipAuthAttach: true },
    )
  })

  it.each([400, 404, 409])('%i shows the SAME confirmation', async status => {
    mockPost.mockRejectedValue(httpError(status))
    const user = userEvent.setup()
    renderPage()
    await send(user)
    const confirmation = await screen.findByTestId('participant-forgot-confirmation')
    expect(confirmation).toHaveTextContent(PARTICIPANT_FORGOT_CONFIRMATION)
    expect(screen.queryByTestId('participant-forgot-error')).not.toBeInTheDocument()
  })

  it('429 shows its own copy and keeps the form', async () => {
    mockPost.mockRejectedValue(httpError(429))
    const user = userEvent.setup()
    renderPage()
    await send(user)
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many tries. Wait a minute')
    expect(screen.queryByTestId('participant-forgot-confirmation')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Email')).toHaveValue('dana@example.test')
  })

  it.each([500, 503])('%i says try again and keeps the email', async status => {
    mockPost.mockRejectedValue(httpError(status))
    const user = userEvent.setup()
    renderPage()
    await send(user)
    expect(await screen.findByRole('alert')).toHaveTextContent('Try again')
    expect(screen.getByLabelText('Email')).toHaveValue('dana@example.test')
  })

  it('never renders a reset link or the exercise name', async () => {
    mockPost.mockResolvedValue({ status: 202, data: { resetUrl: 'https://x.test/reset#token=SECRET' } })
    const user = userEvent.setup()
    const { container } = renderPage()
    await send(user)
    await screen.findByTestId('participant-forgot-confirmation')
    expect(container.textContent).not.toContain('SECRET')
    expect(container.textContent).not.toContain('token=')
    // The only link is the one back to sign-in.
    expect(Array.from(container.querySelectorAll('a')).map(a => a.getAttribute('href'))).toEqual(['/login'])
  })
})
