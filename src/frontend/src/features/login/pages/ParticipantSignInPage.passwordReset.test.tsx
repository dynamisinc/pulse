/**
 * ParticipantSignInPage — forgot password link and temporary-password sign-in (#576).
 *  - the Password tab links to /forgot (a real link; the other tabs do not);
 *  - a password sign-in answering 200 { passwordChangeRequired, resetToken } creates NO session
 *    and navigates to /reset with the token in router STATE, never in the URL;
 *  - an ordinary envelope still signs in exactly as before.
 * `@/core/services/api` and `@/core/auth` are mocked at the module boundary.
 */
import type { ReactNode } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/core/services/api'
import { setTokens } from '@/core/auth'
import { resolveExerciseContext } from '@/core/exerciseContext'
import { PARTICIPANT_FORGOT_PATH, PARTICIPANT_RESET_PATH } from '@/features/app-shell/constants'
import { ParticipantSignInPage } from './ParticipantSignInPage'

vi.mock('@/core/services/api', () => ({ api: { post: vi.fn() } }))
vi.mock('@/core/config/mockData', () => ({ USE_MOCK_DATA: false }))
vi.mock('@/core/auth', () => ({ setTokens: vi.fn(), resetClientSession: vi.fn() }))
vi.mock('@/core/exerciseContext', () => ({ resolveExerciseContext: vi.fn() }))
vi.mock('@/features/pwa/install/installEnv', () => ({ isStandalone: () => false }))

const mockNavigate = vi.fn()
vi.mock('react-router-dom', async importOriginal => {
  const actual = await importOriginal<typeof import('react-router-dom')>()
  return { ...actual, useNavigate: () => mockNavigate }
})

const mockPost = vi.mocked(api.post)
const mockSetTokens = vi.mocked(setTokens)

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>{children}</MemoryRouter>
      </QueryClientProvider>
    )
  }
  return render(<ParticipantSignInPage />, { wrapper: Wrapper })
}

async function signInWithPassword(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Password' }))
  await user.type(screen.getByLabelText('Handle'), 'dreyes')
  await user.type(screen.getByLabelText('Password'), 'temp-pass-1')
  await user.click(screen.getByRole('button', { name: 'Sign in' }))
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(resolveExerciseContext).mockRejectedValue(new Error('no host'))
})

describe('Forgot password link', () => {
  it('is on the Password tab and goes to /forgot', async () => {
    const user = userEvent.setup()
    renderPage()
    expect(screen.queryByRole('link', { name: 'Forgot password?' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Password' }))
    expect(screen.getByRole('link', { name: 'Forgot password?' }))
      .toHaveAttribute('href', PARTICIPANT_FORGOT_PATH)
  })

  it('is not on the other tabs', async () => {
    const user = userEvent.setup()
    renderPage()
    await user.click(screen.getByRole('button', { name: 'View-only code' }))
    expect(screen.queryByRole('link', { name: 'Forgot password?' })).not.toBeInTheDocument()
  })
})

describe('temporary-password sign-in (passwordChangeRequired)', () => {
  it('navigates to /reset with the token in router state and creates no session', async () => {
    mockPost.mockResolvedValue({ status: 200, data: { passwordChangeRequired: true, resetToken: 'reset-tok-1' } })
    const user = userEvent.setup()
    renderPage()
    await signInWithPassword(user)

    await waitFor(() => expect(mockNavigate).toHaveBeenCalledTimes(1))
    expect(mockNavigate).toHaveBeenCalledWith(PARTICIPANT_RESET_PATH, {
      state: { resetToken: 'reset-tok-1' },
    })
    // The token is never in the path/URL argument.
    expect(String(mockNavigate.mock.calls[0]?.[0])).not.toContain('reset-tok-1')
    expect(mockSetTokens).not.toHaveBeenCalled()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('an ordinary session envelope still signs in (no reset navigation)', async () => {
    mockPost.mockResolvedValue({ status: 200, data: { token: 't', refreshToken: 'r' } })
    const user = userEvent.setup()
    renderPage()
    await signInWithPassword(user)
    await waitFor(() => expect(mockSetTokens).toHaveBeenCalled())
    expect(mockNavigate).not.toHaveBeenCalledWith(PARTICIPANT_RESET_PATH, expect.anything())
  })

  it('a change-required body with no token fails closed to the generic error', async () => {
    mockPost.mockResolvedValue({ status: 200, data: { passwordChangeRequired: true } })
    const user = userEvent.setup()
    renderPage()
    await signInWithPassword(user)
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not sign in')
    expect(mockNavigate).not.toHaveBeenCalled()
    expect(mockSetTokens).not.toHaveBeenCalled()
  })
})
