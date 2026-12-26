import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WelcomeCard } from './WelcomeCard'

const world = vi.hoisted(() => ({ canWrite: true, isReadOnly: false }))
vi.mock('@/core/auth', () => ({ useSession: () => ({ isReadOnly: world.isReadOnly }) }))
vi.mock('@/features/participant-shell/writeGate', () => ({ useCanWrite: () => world.canWrite }))
vi.mock('../socialDirectory', () => ({
  useSocialDirectory: () => ({
    self: { id: 'p-1', displayName: 'Maria Lopez', handle: 'maria_lopez' },
  }),
}))

beforeEach(() => {
  window.localStorage.clear()
  world.canWrite = true
  world.isReadOnly = false
})
afterEach(() => window.localStorage.clear())

describe('WelcomeCard', () => {
  it('tells a new player who they are, and stays closed after "Got it"', async () => {
    const first = render(<WelcomeCard />)
    expect(screen.getByRole('heading', { name: 'Welcome, Maria Lopez' })).toBeInTheDocument()
    expect(screen.getByText(/@maria_lopez/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Got it' }))
    expect(screen.queryByTestId('welcome-card')).toBeNull()
    first.unmount()
    render(<WelcomeCard />)
    expect(screen.queryByTestId('welcome-card')).toBeNull()
  })

  it.each([['an ended exercise', false, false], ['a view-only session', true, true]])(
    'is absent for %s', (_name, canWrite, isReadOnly) => {
      world.canWrite = canWrite
      world.isReadOnly = isReadOnly
      render(<WelcomeCard />)
      expect(screen.queryByTestId('welcome-card')).toBeNull()
    },
  )

  it('keeps the fiction: no exercise or staff wording', () => {
    render(<WelcomeCard />)
    expect(screen.getByTestId('welcome-card')).not.toHaveTextContent(/exercise|controller|simulat/i)
  })
})
