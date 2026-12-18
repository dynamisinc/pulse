/**
 * StaffForgotPasswordPage tests (story 21, #576; decision 6): ONE confirmation for 2xx and every
 * 4xx except 429, fixed 429 copy, retry copy for 5xx / network, the org slug carried from
 * `?org=`, and no reset link ever rendered. `@/core/services/api` is mocked.
 */
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { AxiosError, type AxiosResponse } from 'axios'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/core/services/api'
import {
  STAFF_FORGOT_CONFIRMATION,
  STAFF_FORGOT_FALLBACK,
  STAFF_FORGOT_RATE_LIMIT_MESSAGE,
  STAFF_FORGOT_RETRY_MESSAGE,
  StaffForgotPasswordPage,
} from './StaffForgotPasswordPage'

vi.mock('@/core/services/api', () => ({ api: { post: vi.fn() } }))
vi.mock('@/core/config/mockData', () => ({ USE_MOCK_DATA: false }))

const mockNavigate = vi.fn()
vi.mock('react-router-dom', async importOriginal => {
  const actual = await importOriginal<typeof import('react-router-dom')>()
  return { ...actual, useNavigate: () => mockNavigate }
})

const mockPost = vi.mocked(api.post)

function httpError(status: number): AxiosError {
  const error = new AxiosError('failed')
  error.response = { status, data: { error: 'whatever-the-server-said' } } as AxiosResponse
  return error
}

function renderPage(search = '') {
  return render(
    <MemoryRouter initialEntries={[`/staff/forgot${search}`]}>
      <StaffForgotPasswordPage />
    </MemoryRouter>,
  )
}

async function send(user: ReturnType<typeof userEvent.setup>, email = 'ada@harbor.example') {
  await user.type(screen.getByLabelText(/^Email/), email)
  await user.click(screen.getByRole('button', { name: 'Send reset link' }))
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('StaffForgotPasswordPage', () => {
  it('has a labelled email field (autocomplete=username) focused on load, and a back link', () => {
    renderPage()
    const field = screen.getByLabelText(/^Email/)
    expect(field).toHaveAttribute('autocomplete', 'username')
    expect(field).toHaveFocus()
    expect(screen.getByRole('button', { name: 'Back to sign-in' })).toBeInTheDocument()
  })

  it('202 shows the uniform confirmation with the no-email fallback, focused on the heading', async () => {
    mockPost.mockResolvedValue({ status: 202, data: '' })
    const user = userEvent.setup()
    renderPage()
    await send(user)
    const heading = await screen.findByRole('heading', { name: 'Check your email' })
    await waitFor(() => expect(heading).toHaveFocus())
    const confirmation = screen.getByTestId('staff-forgot-confirmation')
    expect(confirmation).toHaveTextContent(STAFF_FORGOT_CONFIRMATION)
    expect(confirmation).toHaveTextContent(STAFF_FORGOT_FALLBACK)
    expect(confirmation).toHaveTextContent('ask your organization admin for a reset link')
    expect(screen.getByRole('status')).toBe(confirmation.querySelector('[role="status"]'))
  })

  it('posts { email } with no orgSlug on the bare address, never attaching a bearer', async () => {
    mockPost.mockResolvedValue({ status: 202, data: '' })
    const user = userEvent.setup()
    renderPage()
    await send(user, '  ada@harbor.example ')
    await screen.findByTestId('staff-forgot-confirmation')
    expect(mockPost).toHaveBeenCalledWith(
      '/auth/password/forgot',
      { email: 'ada@harbor.example' },
      { _pulseSkipAuthAttach: true },
    )
  })

  it('carries a valid ?org= slug as orgSlug (trimmed, lower-cased)', async () => {
    mockPost.mockResolvedValue({ status: 202, data: '' })
    const user = userEvent.setup()
    renderPage('?org=Harbor-County')
    await send(user)
    await screen.findByTestId('staff-forgot-confirmation')
    expect(mockPost.mock.calls[0]?.[1]).toEqual({
      email: 'ada@harbor.example',
      orgSlug: 'harbor-county',
    })
  })

  it('ignores a malformed ?org= (no orgSlug sent)', async () => {
    mockPost.mockResolvedValue({ status: 202, data: '' })
    const user = userEvent.setup()
    renderPage('?org=bad%20slug!')
    await send(user)
    await screen.findByTestId('staff-forgot-confirmation')
    expect(mockPost.mock.calls[0]?.[1]).toEqual({ email: 'ada@harbor.example' })
  })

  it.each([400, 404, 409, 422])('%i shows the SAME confirmation as 202', async status => {
    mockPost.mockRejectedValue(httpError(status))
    const user = userEvent.setup()
    renderPage()
    await send(user)
    const confirmation = await screen.findByTestId('staff-forgot-confirmation')
    expect(confirmation).toHaveTextContent(STAFF_FORGOT_CONFIRMATION)
    expect(confirmation).toHaveTextContent(STAFF_FORGOT_FALLBACK)
    expect(screen.queryByTestId('staff-forgot-error')).not.toBeInTheDocument()
  })

  it('429 shows the fixed too-many-requests copy in an alert and keeps the form', async () => {
    mockPost.mockRejectedValue(httpError(429))
    const user = userEvent.setup()
    renderPage()
    await send(user)
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(STAFF_FORGOT_RATE_LIMIT_MESSAGE)
    expect(alert).not.toHaveTextContent('whatever-the-server-said')
    expect(screen.queryByTestId('staff-forgot-confirmation')).not.toBeInTheDocument()
    expect(screen.getByLabelText(/^Email/)).toHaveValue('ada@harbor.example')
  })

  it.each([500, 503])('%i says try again and keeps the typed email', async status => {
    mockPost.mockRejectedValue(httpError(status))
    const user = userEvent.setup()
    renderPage()
    await send(user)
    expect(await screen.findByRole('alert')).toHaveTextContent(STAFF_FORGOT_RETRY_MESSAGE)
    expect(screen.getByLabelText(/^Email/)).toHaveValue('ada@harbor.example')
  })

  it('a network failure says try again', async () => {
    mockPost.mockRejectedValue(new AxiosError('Network Error'))
    const user = userEvent.setup()
    renderPage()
    await send(user)
    expect(await screen.findByRole('alert')).toHaveTextContent(STAFF_FORGOT_RETRY_MESSAGE)
  })

  it('never renders a link or an href, whatever the server returns', async () => {
    mockPost.mockResolvedValue({ status: 202, data: { resetUrl: 'https://x.test/staff/reset#token=SECRET' } })
    const user = userEvent.setup()
    const { container } = renderPage()
    await send(user)
    await screen.findByTestId('staff-forgot-confirmation')
    expect(container.querySelector('a[href]')).toBeNull()
    expect(container.textContent).not.toContain('SECRET')
    expect(container.textContent).not.toContain('token=')
  })

  it('goes back to the org sign-in address when it came from one', async () => {
    const user = userEvent.setup()
    renderPage('?org=harbor-county')
    await user.click(screen.getByRole('button', { name: 'Back to sign-in' }))
    expect(mockNavigate).toHaveBeenCalledWith('/o/harbor-county')
  })

  it('goes back to /staff/login on the bare address', async () => {
    const user = userEvent.setup()
    renderPage()
    await user.click(screen.getByRole('button', { name: 'Back to sign-in' }))
    expect(mockNavigate).toHaveBeenCalledWith('/staff/login')
  })
})
