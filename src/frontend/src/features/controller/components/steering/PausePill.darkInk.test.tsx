/**
 * The pause popover sits on the console's dark card. Resume (while the world is frozen) must be the
 * filled button, and the quiet buttons must carry light ink, not COBRA's navy.
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ThemeProvider } from '@mui/material/styles'
import { cobraTheme } from '@/theme/cobraTheme'
import { consoleChrome } from '../../consoleChrome'
import type * as PauseModule from '../../hooks/usePauseState'
import { PausePill } from './PausePill'

const state = vi.hoisted(() => ({ tier: 'freeze' as 'freeze' | 'running' }))
vi.mock('../../access', () => ({ useCanControl: () => true }))
vi.mock('../../hooks/usePauseState', async importOriginal => ({
  ...(await importOriginal<typeof PauseModule>()),
  usePauseState: () => ({
    tier: state.tier,
    label: state.tier === 'freeze' ? 'WORLD FROZEN' : 'RUNNING',
    isPaused: state.tier === 'freeze',
    overlayRegister: 'out-of-fiction',
    setTier: vi.fn(),
    resume: vi.fn(),
    setOverlayRegister: vi.fn(),
    refusal: undefined,
    dismissRefusal: vi.fn(),
  }),
}))

const rgb = (hex: string): string => {
  const n = parseInt(hex.slice(1), 16)
  return `rgb(${n >> 16}, ${(n >> 8) & 255}, ${n & 255})`
}

const open = (tier: 'freeze' | 'running') => {
  state.tier = tier
  render(<ThemeProvider theme={cobraTheme}><PausePill /></ThemeProvider>)
  fireEvent.click(screen.getByTestId('pause-pill'))
}

describe('PausePill on the dark console', () => {
  it('while frozen, Resume is the filled button and Cancel / Change are light on dark', () => {
    open('freeze')
    expect(getComputedStyle(screen.getByTestId('pause-resume')).backgroundColor)
      .toBe(rgb(cobraTheme.palette.buttonPrimary.main))
    expect(getComputedStyle(screen.getByTestId('pause-cancel')).color).toBe(rgb(consoleChrome.ink))
    expect(getComputedStyle(screen.getByTestId('pause-apply')).color).toBe(rgb(consoleChrome.ink))
    expect(screen.getByTestId('pause-apply')).toHaveTextContent('Change')
  })

  it('while running, Pause is the filled button', () => {
    open('running')
    expect(screen.getByTestId('pause-apply')).toHaveTextContent('Pause')
    expect(screen.queryByTestId('pause-resume')).toBeNull()
  })
})
