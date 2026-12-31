/**
 * ParticipantResetPasswordPage tests (story 21, #576): token from the #fragment (stripped) or from
 * router state (temporary-password flow), policy codes with the 8-character floor, the uniform
 * invalid-token message, success with a Sign in link, and the token never in a URL query.
 * `@/core/services/api` is mocked.
 */
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { AxiosError, type AxiosResponse } from 'axios'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/core/services/api'
import {
  PARTICIPANT_FINISH_SIGN_IN_MESSAGE,
  PARTICIPANT_INVALID_LINK_MESSAGE,
  ParticipantResetPasswordPage,
} from './ParticipantResetPasswordPage'

vi.mock('@/core/services/api', () => ({ api: { post: vi.fn() } }))
vi.mock('@/core/config/mockData', () => ({ USE_MOCK_DATA: false }))

const mockPost = vi.mocked(api.post)
const GOOD = 'eight-chars-ok'

function httpError(status: number, data?: unknown): AxiosError {
  const error = new AxiosError('failed')
  error.response = { status, data } as AxiosResponse
  return error
}

function renderPage(options: { hash?: string | null; state?: unknown } = {}) {
  const { hash = '#token=abc123', state } = options
  window.history.replaceState(null, '', `/reset${hash ?? ''}`)
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[{ pathname: '/reset', state }]}>
        <ParticipantResetPasswordPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

async function fillAndSubmit(user: ReturnType<typeof userEvent.setup>, a = GOOD, b = GOOD) {
  await user.type(screen.getByLabelText(/^New password/), a)
  await user.type(screen.getByLabelText(/^Confirm new password/), b)
  await user.click(screen.getByRole('button', { name: 'Set password' }))
}

beforeEach(() => vi.clearAllMocks())

describe('ParticipantResetPasswordPage', () => {
  it('reads the token from the fragment, strips it, and POSTs it only in the body', async () => {
    mockPost.mockResolvedValue({ status: 204 })
    const user = userEvent.setup()
    renderPage()
    expect(window.location.hash).toBe('')
    expect(window.location.href).not.toContain('abc123')
    expect(window.location.search).toBe('')
    await fillAndSubmit(user)
    expect(mockPost).toHaveBeenCalledWith(
      '/auth/password/reset',
      { token: 'abc123', newPassword: GOOD },
      { _pulseSkipAuthAttach: true },
    )
  })

  it('takes the token from router state (temporary-password flow) with the finish-signing-in copy', async () => {
    mockPost.mockResolvedValue({ status: 204 })
    const user = userEvent.setup()
    renderPage({ hash: null, state: { resetToken: 'state-token' } })
    expect(screen.getByRole('heading', { name: 'Choose a new password' })).toBeInTheDocument()
    expect(screen.getByText(PARTICIPANT_FINISH_SIGN_IN_MESSAGE)).toBeInTheDocument()
    await fillAndSubmit(user)
    expect(mockPost.mock.calls[0]?.[1]).toEqual({ token: 'state-token', newPassword: GOOD })
    expect(window.location.href).not.toContain('state-token')
  })

  it('a fragment link says "Set your password" without the finish-signing-in line', () => {
    renderPage()
    expect(screen.getByRole('heading', { name: 'Set your password' })).toBeInTheDocument()
    expect(screen.queryByText(PARTICIPANT_FINISH_SIGN_IN_MESSAGE)).not.toBeInTheDocument()
  })

  it('hints the 8-character floor', () => {
    renderPage()
    expect(screen.getByText('At least 8 characters.')).toBeInTheDocument()
    expect(screen.getByLabelText(/^New password/)).toHaveAccessibleDescription('At least 8 characters.')
  })

  it('success shows Password set (focused) and a real Sign in link to /login', async () => {
    mockPost.mockResolvedValue({ status: 204 })
    const user = userEvent.setup()
    renderPage()
    await fillAndSubmit(user)
    const heading = await screen.findByRole('heading', { name: 'Password set' })
    await waitFor(() => expect(heading).toHaveFocus())
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login')
    expect(screen.queryByLabelText(/^New password/)).not.toBeInTheDocument()
  })

  it('invalid-token shows the uniform message and no form', async () => {
    mockPost.mockRejectedValue(httpError(400, { error: 'invalid-token' }))
    const user = userEvent.setup()
    renderPage()
    await fillAndSubmit(user)
    expect(await screen.findByRole('alert')).toHaveTextContent(PARTICIPANT_INVALID_LINK_MESSAGE)
    expect(PARTICIPANT_INVALID_LINK_MESSAGE).toBe(
      'This link is invalid or has expired. Ask your exercise controller for a new one.',
    )
    expect(screen.queryByLabelText(/^New password/)).not.toBeInTheDocument()
  })

  it('no token at all shows the invalid-link state without calling the server', () => {
    renderPage({ hash: null })
    expect(screen.getByTestId('participant-reset-invalid')).toBeInTheDocument()
    expect(mockPost).not.toHaveBeenCalled()
  })

  it.each([
    ['password-too-short', 'Use at least 8 characters.'],
    ['password-too-long', 'Use no more than 128 characters.'],
    ['password-too-common', 'That password is too common. Choose a less guessable one.'],
    ['password-contains-personal-info', 'Do not include your name or email in the password.'],
    ['something-new', 'Choose a different password.'],
  ])('policy code %s shows its message and keeps the form', async (code, message) => {
    mockPost.mockRejectedValue(httpError(400, { error: code }))
    const user = userEvent.setup()
    renderPage()
    await fillAndSubmit(user)
    const alert = await screen.findByTestId('participant-reset-error')
    expect(alert).toHaveTextContent(message)
    expect(screen.getByRole('button', { name: 'Set password' })).toBeInTheDocument()
  })

  it('429 and network failures have their own copy', async () => {
    mockPost.mockRejectedValueOnce(httpError(429))
    const user = userEvent.setup()
    renderPage()
    await fillAndSubmit(user)
    expect(await screen.findByTestId('participant-reset-error')).toHaveTextContent('Too many tries')
    mockPost.mockRejectedValueOnce(new AxiosError('Network Error'))
    await user.click(screen.getByRole('button', { name: 'Set password' }))
    await waitFor(() =>
      expect(screen.getByTestId('participant-reset-error')).toHaveTextContent('Could not reach the server'))
  })

  it('refuses mismatched passwords without calling the server', async () => {
    const user = userEvent.setup()
    renderPage()
    await fillAndSubmit(user, GOOD, 'something-else-1')
    expect(await screen.findByTestId('participant-reset-error')).toHaveTextContent('do not match')
    expect(mockPost).not.toHaveBeenCalled()
  })

  it('has a show/hide toggle with aria-pressed', async () => {
    const user = userEvent.setup()
    renderPage()
    const toggle = screen.getByRole('button', { name: 'Show passwords' })
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByLabelText(/^New password/)).toHaveAttribute('type', 'text')
  })
})
