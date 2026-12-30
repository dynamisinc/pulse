/**
 * features/controller/components/steering/PausePill.readout.test.tsx
 * ---------------------------------------------------------------------------
 * The non-controller pause READOUT while the scenario clock is still being read (F4): it is
 * not a live region until the status is known (unless a pause tier is active), and it is
 * mounted afresh then, so a screen reader does not hear "CHECKING CLOCK" turn into "RUNNING"
 * on every load. Later changes (a pause) are still announced through the same live region.
 */
import type { ReactNode } from 'react'
import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ThemeProvider } from '@mui/material/styles'
import { cobraTheme } from '@/theme/cobraTheme'
import { usePauseState, type PauseState, type PauseTier } from '../../hooks/usePauseState'
import { PausePill } from './PausePill'

// A read-only session: the pill renders as a readout.
vi.mock('@/features/controller/access/useCanControl', () => ({
  useCanControl: () => false,
  useCanEditContent: () => false,
  useCanStaffPost: () => false,
  useCanStaffPin: () => false,
}))

vi.mock('../../hooks/usePauseState', async () => {
  const actual = await vi.importActual<typeof import('../../hooks/usePauseState')>(
    '../../hooks/usePauseState',
  )
  return { ...actual, usePauseState: vi.fn() }
})

const mockedUsePauseState = vi.mocked(usePauseState)

function stub(tier: PauseTier, overrides: Partial<PauseState> = {}): PauseState {
  return {
    tier,
    label: tier === 'running' ? 'RUNNING' : 'INJECTS PAUSED',
    clockStatus: 'started',
    isPaused: tier !== 'running',
    isFrozen: false,
    overlayRegister: 'out-of-fiction',
    setTier: vi.fn(),
    resume: vi.fn(),
    setOverlayRegister: vi.fn(),
    refusal: null,
    dismissRefusal: vi.fn(),
    ...overrides,
  }
}

/** The running tier while the server clock has not been read yet. */
function checkingClock(): PauseState {
  return stub('running', { label: 'CHECKING CLOCK', clockStatus: 'unknown' })
}

function Wrapper({ children }: { children: ReactNode }) {
  return <ThemeProvider theme={cobraTheme}>{children}</ThemeProvider>
}

describe('PausePill readout while the scenario clock is being read (F4)', () => {
  it('is not a live region while the clock is unknown and nothing is paused', () => {
    mockedUsePauseState.mockReturnValue(checkingClock())
    render(<PausePill />, { wrapper: Wrapper })

    const readout = screen.getByTestId('pause-readout')
    expect(readout).toHaveTextContent('CHECKING CLOCK')
    expect(readout).not.toHaveAttribute('role')
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('is a live region from its first appearance when a pause tier is active, even while unknown', () => {
    mockedUsePauseState.mockReturnValue(stub('injects', { clockStatus: 'unknown' }))
    render(<PausePill />, { wrapper: Wrapper })

    expect(screen.getByRole('status')).toHaveTextContent('Pause state: INJECTS PAUSED')
  })

  it('arrives as a NEW live region holding its text once the clock is known, then announces '
    + 'changes in place', () => {
    mockedUsePauseState.mockReturnValue(checkingClock())
    const { rerender } = render(<PausePill />, { wrapper: Wrapper })
    const reading = screen.getByTestId('pause-readout')

    mockedUsePauseState.mockReturnValue(stub('running'))
    rerender(<PausePill />)

    const known = screen.getByRole('status')
    expect(known).toHaveTextContent('Pause state: RUNNING')
    // A fresh element, not the old one gaining a live role and new text (which could be announced).
    expect(known).not.toBe(reading)
    expect(reading).not.toBeInTheDocument()

    mockedUsePauseState.mockReturnValue(stub('injects'))
    rerender(<PausePill />)

    // The same live region, so a pause IS announced.
    expect(screen.getByRole('status')).toBe(known)
    expect(known).toHaveTextContent('Pause state: INJECTS PAUSED')
  })
})
