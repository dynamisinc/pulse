/** #577: the participant sign-in page offers only the methods the exercise allows. */
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/core/services/api'
import { JoinPage } from './JoinPage'
import { ParticipantSignInPage } from './ParticipantSignInPage'

vi.mock('@/core/services/api', () => ({ api: { get: vi.fn(), post: vi.fn() } }))
vi.mock('@/core/config/mockData', () => ({ USE_MOCK_DATA: false }))
vi.mock('@/core/exerciseContext', () => ({
  resolveExerciseContext: () => Promise.reject(new Error('no exercise name in this test')),
}))
const standalone = vi.hoisted(() => ({ value: false }))
vi.mock('@/features/pwa/install/installEnv', () => ({ isStandalone: () => standalone.value }))

const mockGet = vi.mocked(api.get)

function show(page = <ParticipantSignInPage />) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>{page}</MemoryRouter>
    </QueryClientProvider>,
  )
}

function allow(personalLink: boolean, dayWord: boolean, password: boolean) {
  mockGet.mockResolvedValue({ data: { personalLink, dayWord, password } })
}

const offered = () =>
  Array.from(screen.getByRole('group', { name: 'Sign-in method' }).querySelectorAll('button'))
    .map(button => button.textContent)

beforeEach(() => {
  mockGet.mockReset()
  standalone.value = false
})

describe('the sign-in methods an exercise allows', () => {
  it.each([
    ['all', [true, true, true], false, ["Today's word", 'Password', 'View-only code']],
    ['no word', [true, false, true], false, ['Password', 'View-only code']],
    ['no password', [true, true, false], false, ["Today's word", 'View-only code']],
    ['links only, so the link form shows in a browser too',
      [true, false, false], false, ['Sign-in link', 'View-only code']],
    ['none, which leaves the separate view-only code', [false, false, false], false, ['View-only code']],
    ['no links, home-screen app', [false, true, true], true,
      ["Today's word", 'Password', 'View-only code']],
  ] as const)('%s', async (_, [link, word, password], homeScreen, expected) => {
    standalone.value = homeScreen
    allow(link, word, password)
    show()

    await waitFor(() => expect(offered()).toEqual(expected))
    expect(screen.getByRole('button', { name: expected[0] })).toHaveAttribute('aria-pressed', 'true')
  })

  it('asks without attaching a token', () => {
    allow(true, true, true)
    show()
    expect(mockGet).toHaveBeenCalledWith(
      '/auth/participant/methods', { _pulseSkipAuthAttach: true })
  })

  it('offers everything when the answer cannot be read', async () => {
    mockGet.mockRejectedValue(new Error('offline'))
    show()
    await waitFor(() => expect(mockGet).toHaveBeenCalled())
    expect(offered()).toEqual(["Today's word", 'Password', 'View-only code'])
  })

  it('keeps the form a person picked', async () => {
    allow(true, true, true)
    show()
    await userEvent.click(screen.getByRole('button', { name: 'Password' }))
    expect(screen.getByRole('form', { name: 'Sign in with your account' })).toBeInTheDocument()
  })

  it('does not send people from the join page to a word the exercise does not accept', async () => {
    allow(true, false, true)
    show(<JoinPage />)
    expect(await screen.findByText('To sign in, tap your link again or scan your card.'))
      .toBeInTheDocument()
  })
})
