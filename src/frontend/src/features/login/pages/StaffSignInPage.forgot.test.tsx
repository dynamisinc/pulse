/**
 * StaffSignInPage — "Forgot password?" link on the email form (#576): goes to /staff/forgot, and
 * carries the `/o/:slug` org as `?org=`. `react-router-dom` is mocked like the org tests.
 */
import type { ReactNode } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveExerciseContext } from '@/core/exerciseContext'
import { StaffSignInPage } from './StaffSignInPage'

vi.mock('@/core/services/api', () => ({ api: { post: vi.fn() } }))
vi.mock('@/core/exerciseContext', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/exerciseContext')>()
  return { ...actual, resolveExerciseContext: vi.fn() }
})

const mockNavigate = vi.fn()
let mockParams: Record<string, string> = {}
vi.mock('react-router-dom', () => ({
  useNavigate: () => mockNavigate,
  useParams: () => mockParams,
}))

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  }
  return render(<StaffSignInPage />, { wrapper: Wrapper })
}

beforeEach(() => {
  vi.clearAllMocks()
  mockParams = {}
  vi.mocked(resolveExerciseContext).mockRejectedValue(new Error('no host'))
})

describe('StaffSignInPage forgot password link', () => {
  it('goes to /staff/forgot from the bare email form', async () => {
    const user = userEvent.setup()
    renderPage()
    await user.click(await screen.findByRole('button', { name: 'Forgot password?' }))
    expect(mockNavigate).toHaveBeenCalledWith('/staff/forgot')
  })

  it('carries the org address as ?org=', async () => {
    mockParams = { slug: 'harbor-county' }
    const user = userEvent.setup()
    renderPage()
    await user.click(await screen.findByRole('button', { name: 'Forgot password?' }))
    expect(mockNavigate).toHaveBeenCalledWith('/staff/forgot?org=harbor-county')
  })

  it('does not carry a malformed org slug', async () => {
    mockParams = { slug: 'bad slug!' }
    const user = userEvent.setup()
    renderPage()
    await user.click(await screen.findByRole('button', { name: 'Forgot password?' }))
    expect(mockNavigate).toHaveBeenCalledWith('/staff/forgot')
  })
})
