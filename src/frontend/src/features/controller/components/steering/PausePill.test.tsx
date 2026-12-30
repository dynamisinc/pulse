/**
 * features/controller/components/steering/PausePill.test.tsx
 * ---------------------------------------------------------------------------
 * Covers `<PausePill>` (world-steering/03; CTL-023, D5-014/1.3, NFR-001):
 *  - the pill shows the active tier as TEXT + an icon, never colour-only;
 *  - opening the pill reveals the three pause tiers (Pause injects / Pause
 *    engine / Freeze world) + Cancel/Pause popover. "Pause injects" is a LIVE
 *    option again (inject-queue 07, IQ-5; demo-polish C4 had removed the
 *    placeholder): enabled, listed first but NOT the default (the default stays
 *    Pause ENGINE, as since #449), and applying it sets the existing `injects`
 *    tier through `setTier` with no confirm step;
 *  - selecting Freeze routes through an explicit confirm step before the tier
 *    takes effect — "Back" returns to the tier list without pausing;
 *  - selecting a non-Freeze tier (engine) applies immediately, no confirm step;
 *  - the primary action reads "Resume" while paused;
 *  - the whole control is keyboard-operable — Tab/Enter/Space to open, pick a
 *    tier, and confirm; Escape dismisses.
 *
 * Story 08 (participant pause overlay) adds the PARTICIPANT PAUSE PAGE selector
 * beside the tier radios: both options render with their consequence copy, the
 * store's current value is the checked one, a click and a keyboard Space both
 * write through `setOverlayRegister`, and the Freeze confirm step restates which
 * page participants will get. AC5 depends on this selector existing — without it
 * the register was always the store default and `in-fiction` was unreachable.
 *
 * `usePauseState` is mocked at the module boundary (mirrors
 * `SwampedModeToggle.test.tsx`'s hook-mock precedent) so each test drives the
 * component's rendering + interactions directly and deterministically.
 */
import type { ReactElement } from 'react'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ThemeProvider } from '@mui/material/styles'
import { cobraTheme } from '@/theme/cobraTheme'
import { usePauseState, type PauseState, type PauseTier } from '../../hooks/usePauseState'
import { PausePill } from './PausePill'
import { resetStubSession, setStubSession } from '@/core/auth/rolePermissions.testUtils'

vi.mock('@/core/auth/session', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/auth/session')>()),
  useOptionalSession: (await import('@/core/auth/rolePermissions.testUtils')).stubbedSession,
}))

// Demo-feedback story 11 (DF-14): the console's write controls render only for a controller
// session, and this suite mounts none, so the read-only gate is fixed to "controller" here.
vi.mock('@/features/controller/access/useCanControl', () => ({
  useCanControl: () => true,
  useCanEditContent: () => true,
  useCanStaffPost: () => true,
  useCanStaffPin: () => true,
}))

function renderWithTheme(ui: ReactElement) {
  return render(<ThemeProvider theme={cobraTheme}>{ui}</ThemeProvider>)
}

vi.mock('../../hooks/usePauseState', async () => {
  const actual = await vi.importActual<typeof import('../../hooks/usePauseState')>(
    '../../hooks/usePauseState',
  )
  return { ...actual, usePauseState: vi.fn() }
})

const mockedUsePauseState = vi.mocked(usePauseState)

function stub(tier: PauseTier, overrides: Partial<PauseState> = {}): PauseState {
  const labels: Record<PauseTier, PauseState['label']> = {
    running: 'RUNNING',
    injects: 'INJECTS PAUSED',
    engine: 'ENGINE PAUSED',
    freeze: 'WORLD FROZEN',
  }
  return {
    tier,
    label: labels[tier],
    isPaused: tier !== 'running',
    isFrozen: tier === 'freeze',
    overlayRegister: 'out-of-fiction',
    setTier: vi.fn(),
    resume: vi.fn(),
    setOverlayRegister: vi.fn(),
    // No server refusal by default (WR-003) — the notice is absent unless a test
    // asks for it, so every pre-existing expectation here is unchanged.
    refusal: null,
    dismissRefusal: vi.fn(),
    engineAfterResume: null,
    holdsEngine: false,
    stoppedBeforePause: false,
    ...overrides,
  }
}

describe('PausePill — active-tier display (NFR-001: text + icon, never colour-only)', () => {
  it('shows RUNNING with its label text and an icon when unpaused', () => {
    mockedUsePauseState.mockReturnValue(stub('running'))
    renderWithTheme(<PausePill />)

    const pill = screen.getByTestId('pause-pill')
    expect(pill).toHaveTextContent('RUNNING')
    expect(pill.querySelector('svg')).not.toBeNull()
  })

  it('shows INJECTS PAUSED text + icon when that tier is active', () => {
    mockedUsePauseState.mockReturnValue(stub('injects'))
    renderWithTheme(<PausePill />)

    const pill = screen.getByTestId('pause-pill')
    expect(pill).toHaveTextContent('INJECTS PAUSED')
    expect(pill.querySelector('svg')).not.toBeNull()
  })

  it('shows WORLD FROZEN text + icon when frozen', () => {
    mockedUsePauseState.mockReturnValue(stub('freeze'))
    renderWithTheme(<PausePill />)

    const pill = screen.getByTestId('pause-pill')
    expect(pill).toHaveTextContent('WORLD FROZEN')
    expect(pill.querySelector('svg')).not.toBeNull()
  })

  it('exposes the current state via an accessible name (not colour alone)', () => {
    mockedUsePauseState.mockReturnValue(stub('engine'))
    renderWithTheme(<PausePill />)

    expect(
      screen.getByRole('button', { name: /current state: ENGINE PAUSED/i }),
    ).toBeInTheDocument()
  })
})

describe('PausePill — the pause popover', () => {
  it('opening the pill reveals the three tier options + a Pause action', async () => {
    const user = userEvent.setup()
    mockedUsePauseState.mockReturnValue(stub('running'))
    renderWithTheme(<PausePill />)

    await user.click(screen.getByTestId('pause-pill'))

    expect(screen.getByTestId('pause-tier-option-injects')).toBeInTheDocument()
    expect(screen.getByTestId('pause-tier-option-engine')).toBeInTheDocument()
    expect(screen.getByTestId('pause-tier-option-freeze')).toBeInTheDocument()
    expect(screen.getByTestId('pause-apply')).toHaveTextContent('Pause')
  })

  it('selecting Pause engine and applying calls setTier("engine") immediately (no confirm step)', async () => {
    const user = userEvent.setup()
    const setTier = vi.fn()
    mockedUsePauseState.mockReturnValue(stub('running', { setTier }))
    renderWithTheme(<PausePill />)

    await user.click(screen.getByTestId('pause-pill'))
    await user.click(screen.getByTestId('pause-tier-option-engine'))
    await user.click(screen.getByTestId('pause-apply'))

    expect(setTier).toHaveBeenCalledWith('engine')
    expect(setTier).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('pause-freeze-confirm')).not.toBeInTheDocument()
  })

  it('selecting Pause injects and applying calls setTier("injects") immediately (no confirm step)', async () => {
    const user = userEvent.setup()
    const setTier = vi.fn()
    mockedUsePauseState.mockReturnValue(stub('running', { setTier }))
    renderWithTheme(<PausePill />)

    await user.click(screen.getByTestId('pause-pill'))
    await user.click(screen.getByTestId('pause-tier-option-injects'))
    await user.click(screen.getByTestId('pause-apply'))

    expect(setTier).toHaveBeenCalledWith('injects')
    expect(setTier).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('pause-freeze-confirm')).not.toBeInTheDocument()
  })

  it('the primary action reads "Resume" while a tier is active, and calls resume()', async () => {
    const user = userEvent.setup()
    const resume = vi.fn()
    mockedUsePauseState.mockReturnValue(stub('injects', { resume }))
    renderWithTheme(<PausePill />)

    await user.click(screen.getByTestId('pause-pill'))
    const resumeButton = screen.getByTestId('pause-resume')
    expect(resumeButton).toHaveTextContent('Resume')

    await user.click(resumeButton)
    expect(resume).toHaveBeenCalledTimes(1)
  })

  it('does not offer a Resume action while running (nothing to resume from)', async () => {
    const user = userEvent.setup()
    mockedUsePauseState.mockReturnValue(stub('running'))
    renderWithTheme(<PausePill />)

    await user.click(screen.getByTestId('pause-pill'))
    expect(screen.queryByTestId('pause-resume')).not.toBeInTheDocument()
  })
})

describe('PausePill — Pause injects is a LIVE tier (inject-queue 07, IQ-5)', () => {
  // Re-adds the option demo-polish C4 removed (its RE-ENABLE note): a REAL control
  // now that the run sheet's inject queue exists. It is enabled, carries its hint as
  // text, and drives the existing `injects` tier through the existing action.
  it('renders an ENABLED Pause injects radio with its consequence text (never colour-only)', async () => {
    const user = userEvent.setup()
    mockedUsePauseState.mockReturnValue(stub('running'))
    renderWithTheme(<PausePill />)

    await user.click(screen.getByTestId('pause-pill'))

    const option = screen.getByTestId('pause-tier-option-injects')
    expect(option).toHaveTextContent('Pause injects')
    expect(option).toHaveTextContent('World keeps living')
    expect(option.querySelector('input')).toBeEnabled()
    // Nothing in the popover is disabled, and the old placeholder copy is gone.
    const popover = screen.getByTestId('pause-popover')
    expect(popover).not.toHaveTextContent(/no inject queue/i)
    expect(within(popover).queryAllByRole('radio').filter(r => (r as HTMLInputElement).disabled)).toHaveLength(0)
  })

  it('offers Pause injects, Pause engine, Freeze world — in that order — in the tier group', async () => {
    const user = userEvent.setup()
    mockedUsePauseState.mockReturnValue(stub('running'))
    renderWithTheme(<PausePill />)

    await user.click(screen.getByTestId('pause-pill'))

    const tiers = within(screen.getByRole('radiogroup', { name: 'Pause tier' })).getAllByRole('radio')
    expect(tiers.map(r => (r as HTMLInputElement).value)).toEqual(['injects', 'engine', 'freeze'])
  })

  it('still pre-selects Pause ENGINE when running: open the pill, press Pause -> the engine (as since #449)', async () => {
    const user = userEvent.setup()
    const setTier = vi.fn()
    mockedUsePauseState.mockReturnValue(stub('running', { setTier }))
    renderWithTheme(<PausePill />)

    await user.click(screen.getByTestId('pause-pill'))
    // Pause injects is listed first but is NOT the default: the demo plan pauses the engine.
    expect(screen.getByTestId('pause-tier-option-engine').querySelector('input')).toBeChecked()
    expect(screen.getByTestId('pause-tier-option-injects').querySelector('input')).not.toBeChecked()
    await user.click(screen.getByTestId('pause-apply'))

    expect(setTier).toHaveBeenCalledWith('engine')
    expect(setTier).not.toHaveBeenCalledWith('injects')
    expect(setTier).toHaveBeenCalledTimes(1)
  })

  it('while INJECTS PAUSED the pill shows it, the radio is checked, and Resume returns to running', async () => {
    const user = userEvent.setup()
    const resume = vi.fn()
    mockedUsePauseState.mockReturnValue(stub('injects', { resume }))
    renderWithTheme(<PausePill />)

    expect(screen.getByTestId('pause-pill')).toHaveTextContent('INJECTS PAUSED')
    await user.click(screen.getByTestId('pause-pill'))
    expect(screen.getByTestId('pause-tier-option-injects').querySelector('input')).toBeChecked()
    await user.click(screen.getByTestId('pause-resume'))
    expect(resume).toHaveBeenCalledTimes(1)
  })

  it('the engine / freeze tiers still pre-select when they are the active tier', async () => {
    const user = userEvent.setup()
    mockedUsePauseState.mockReturnValue(stub('engine'))
    renderWithTheme(<PausePill />)

    await user.click(screen.getByTestId('pause-pill'))
    expect(screen.getByTestId('pause-tier-option-engine').querySelector('input')).toBeChecked()
  })
})

describe('PausePill — Freeze is guarded by an explicit confirm step', () => {
  it('selecting Freeze does NOT call setTier immediately — it opens a confirm step first', async () => {
    const user = userEvent.setup()
    const setTier = vi.fn()
    mockedUsePauseState.mockReturnValue(stub('running', { setTier }))
    renderWithTheme(<PausePill />)

    await user.click(screen.getByTestId('pause-pill'))
    await user.click(screen.getByTestId('pause-tier-option-freeze'))
    await user.click(screen.getByTestId('pause-apply'))

    expect(setTier).not.toHaveBeenCalled()
    expect(screen.getByTestId('pause-freeze-confirm')).toBeInTheDocument()
  })

  it('confirming the freeze step calls setTier("freeze") exactly once', async () => {
    const user = userEvent.setup()
    const setTier = vi.fn()
    mockedUsePauseState.mockReturnValue(stub('running', { setTier }))
    renderWithTheme(<PausePill />)

    await user.click(screen.getByTestId('pause-pill'))
    await user.click(screen.getByTestId('pause-tier-option-freeze'))
    await user.click(screen.getByTestId('pause-apply'))

    const confirm = screen.getByTestId('pause-freeze-confirm')
    await user.click(within(confirm).getByTestId('pause-freeze-confirm-button'))

    expect(setTier).toHaveBeenCalledWith('freeze')
    expect(setTier).toHaveBeenCalledTimes(1)
  })

  it('"Back" from the confirm step returns to the tier list without pausing', async () => {
    const user = userEvent.setup()
    const setTier = vi.fn()
    mockedUsePauseState.mockReturnValue(stub('running', { setTier }))
    renderWithTheme(<PausePill />)

    await user.click(screen.getByTestId('pause-pill'))
    await user.click(screen.getByTestId('pause-tier-option-freeze'))
    await user.click(screen.getByTestId('pause-apply'))
    expect(screen.getByTestId('pause-freeze-confirm')).toBeInTheDocument()

    await user.click(screen.getByTestId('pause-freeze-back'))

    expect(setTier).not.toHaveBeenCalled()
    expect(screen.queryByTestId('pause-freeze-confirm')).not.toBeInTheDocument()
    expect(screen.getByTestId('pause-tier-option-freeze')).toBeInTheDocument()
  })
})

describe('PausePill — fully keyboard-operable (NFR-001)', () => {
  it('Enter opens the pill, arrow/Tab reaches a tier radio, arrows select the next tier', async () => {
    const user = userEvent.setup()
    mockedUsePauseState.mockReturnValue(stub('running'))
    renderWithTheme(<PausePill />)

    await user.tab() // focus the pill button
    expect(screen.getByTestId('pause-pill')).toHaveFocus()

    await user.keyboard('{Enter}')
    expect(screen.getByTestId('pause-popover')).toBeInTheDocument()

    // Roving radio focus: the checked tier (the default, Pause engine) is the tab stop;
    // arrow down to Freeze.
    const engineRadio = screen.getByTestId('pause-tier-option-engine').querySelector('input')
    expect(engineRadio).not.toBeNull()
    if (engineRadio) engineRadio.focus()
    await user.keyboard('{ArrowDown}')
    expect(screen.getByTestId('pause-tier-option-freeze').querySelector('input')).toBeChecked()
  })

  it('Pause injects is reachable and appliable by keyboard alone (focus, Space, Enter)', async () => {
    const user = userEvent.setup()
    const setTier = vi.fn()
    mockedUsePauseState.mockReturnValue(stub('running', { setTier }))
    renderWithTheme(<PausePill />)

    await user.tab() // the pill
    await user.keyboard('{Enter}')
    expect(screen.getByTestId('pause-popover')).toBeInTheDocument()

    // Move off it and back with the arrow keys, then select it with Space.
    const engineRadio = screen.getByTestId('pause-tier-option-engine').querySelector('input')
    if (engineRadio) engineRadio.focus()
    await user.keyboard('{ArrowUp}') // arrow selection wraps to the previous tier: Pause injects
    const injectsRadio = screen.getByTestId('pause-tier-option-injects').querySelector('input')
    expect(injectsRadio).toBeChecked()
    expect(injectsRadio).toHaveFocus()

    screen.getByTestId('pause-apply').focus()
    await user.keyboard('{Enter}')
    expect(setTier).toHaveBeenCalledWith('injects')
    expect(setTier).toHaveBeenCalledTimes(1)
  })

  it('the Freeze confirm step is reachable and dismissable by keyboard alone (Tab + Enter)', async () => {
    const user = userEvent.setup()
    const setTier = vi.fn()
    mockedUsePauseState.mockReturnValue(stub('running', { setTier }))
    renderWithTheme(<PausePill />)

    await user.click(screen.getByTestId('pause-pill'))

    const freezeRadio = screen.getByTestId('pause-tier-option-freeze').querySelector('input')
    expect(freezeRadio).not.toBeNull()
    if (freezeRadio) freezeRadio.focus()
    await user.keyboard(' ')

    screen.getByTestId('pause-apply').focus()
    await user.keyboard('{Enter}')

    expect(screen.getByTestId('pause-freeze-confirm')).toBeInTheDocument()

    // Dismiss via keyboard (Back button), reachable by Tab, activated by Enter.
    screen.getByTestId('pause-freeze-back').focus()
    await user.keyboard('{Enter}')

    expect(setTier).not.toHaveBeenCalled()
    expect(screen.queryByTestId('pause-freeze-confirm')).not.toBeInTheDocument()
  })

  it('Escape dismisses the popover', async () => {
    const user = userEvent.setup()
    mockedUsePauseState.mockReturnValue(stub('running'))
    renderWithTheme(<PausePill />)

    await user.click(screen.getByTestId('pause-pill'))
    expect(screen.getByTestId('pause-popover')).toBeInTheDocument()

    await user.keyboard('{Escape}')
    expect(screen.queryByTestId('pause-popover')).not.toBeInTheDocument()
  })
})

describe('PausePill — overlay register is not rendered by this control', () => {
  it('never renders an OverlayLayer/pause-page element — this control only triggers state', () => {
    mockedUsePauseState.mockReturnValue(stub('freeze'))
    renderWithTheme(<PausePill />)

    expect(screen.queryByTestId('overlay-layer')).not.toBeInTheDocument()
    // With the popover CLOSED nothing quotes the participant copy either. (Open, the
    // story-08 selector deliberately QUOTES it as staff copy so a controller can see
    // the consequence of the choice — that is a label, never a rendered pause page.)
    expect(screen.queryByText(/EXERCISE PAUSED/i)).not.toBeInTheDocument()
  })
})

describe('PausePill — participant pause page selector (story 08; AC1/AC5, NFR-001)', () => {
  it('renders both options with their consequence copy, not register jargon', async () => {
    const user = userEvent.setup()
    mockedUsePauseState.mockReturnValue(stub('running'))
    renderWithTheme(<PausePill />)

    await user.click(screen.getByTestId('pause-pill'))

    const group = screen.getByTestId('pause-register-group')
    expect(group).toHaveTextContent('PARTICIPANT PAUSE PAGE')
    expect(group).toHaveTextContent('What participants see while the world is frozen')
    expect(group).toHaveTextContent('EXERCISE PAUSED')
    expect(group).toHaveTextContent("We'll be right back")
    expect(group).toHaveTextContent('Breaks the fiction on purpose')
    expect(group).toHaveTextContent('Keeps participants in the scenario')
  })

  it('checks the option the shared store currently holds — the selection is state, not colour', async () => {
    const user = userEvent.setup()
    mockedUsePauseState.mockReturnValue(stub('running', { overlayRegister: 'in-fiction' }))
    renderWithTheme(<PausePill />)

    await user.click(screen.getByTestId('pause-pill'))

    const inFiction = within(screen.getByTestId('pause-register-option-in-fiction')).getByRole('radio')
    const outOfFiction = within(
      screen.getByTestId('pause-register-option-out-of-fiction'),
    ).getByRole('radio')
    expect(inFiction).toBeChecked()
    expect(outOfFiction).not.toBeChecked()
  })

  it('defaults to out-of-fiction — the conservative choice', async () => {
    const user = userEvent.setup()
    mockedUsePauseState.mockReturnValue(stub('running'))
    renderWithTheme(<PausePill />)

    await user.click(screen.getByTestId('pause-pill'))

    expect(
      within(screen.getByTestId('pause-register-option-out-of-fiction')).getByRole('radio'),
    ).toBeChecked()
  })

  it('writes a click through to setOverlayRegister — the ONE store, no second path', async () => {
    const user = userEvent.setup()
    const setOverlayRegister = vi.fn()
    mockedUsePauseState.mockReturnValue(stub('running', { setOverlayRegister }))
    renderWithTheme(<PausePill />)

    await user.click(screen.getByTestId('pause-pill'))
    await user.click(
      within(screen.getByTestId('pause-register-option-in-fiction')).getByRole('radio'),
    )

    expect(setOverlayRegister).toHaveBeenCalledWith('in-fiction')
  })

  it('is operable by keyboard alone — Space on the focused option selects it (NFR-001)', async () => {
    const user = userEvent.setup()
    const setOverlayRegister = vi.fn()
    mockedUsePauseState.mockReturnValue(stub('running', { setOverlayRegister }))
    renderWithTheme(<PausePill />)

    await user.click(screen.getByTestId('pause-pill'))

    const inFiction = within(screen.getByTestId('pause-register-option-in-fiction')).getByRole('radio')
    inFiction.focus()
    expect(inFiction).toHaveFocus()

    await user.keyboard(' ')

    expect(setOverlayRegister).toHaveBeenCalledWith('in-fiction')
  })

  it('the Freeze confirm step restates which page participants will get', async () => {
    const user = userEvent.setup()
    mockedUsePauseState.mockReturnValue(stub('running', { overlayRegister: 'in-fiction' }))
    renderWithTheme(<PausePill />)

    await user.click(screen.getByTestId('pause-pill'))
    const freezeRadio = within(screen.getByTestId('pause-tier-option-freeze')).getByRole('radio')
    await user.click(freezeRadio)
    await user.click(screen.getByTestId('pause-apply'))

    expect(screen.getByTestId('pause-freeze-confirm-register')).toHaveTextContent(
      "They will see: In fiction — \"We'll be right back\"",
    )
  })

  it('the selector is not shown during the Freeze confirm step (one decision at a time)', async () => {
    const user = userEvent.setup()
    mockedUsePauseState.mockReturnValue(stub('running'))
    renderWithTheme(<PausePill />)

    await user.click(screen.getByTestId('pause-pill'))
    await user.click(within(screen.getByTestId('pause-tier-option-freeze')).getByRole('radio'))
    await user.click(screen.getByTestId('pause-apply'))

    expect(screen.queryByTestId('pause-register-group')).not.toBeInTheDocument()
  })
})

describe('PausePill — a REFUSED Freeze is announced, not silently reverted (WR-003, NFR-001)', () => {
  const refusal = {
    tier: 'freeze' as const,
    outcome: 'not-applicable-in-lifecycle-state',
    reason:
      'Freeze is not applicable before StartEx — this exercise is staged. ' +
      'Take the exercise Live first; there is no running world to freeze.',
  }

  it('renders no refusal notice when there is nothing to report', () => {
    mockedUsePauseState.mockReturnValue(stub('running'))
    renderWithTheme(<PausePill />)

    expect(screen.queryByTestId('pause-refusal')).not.toBeInTheDocument()
  })

  it("shows the server's reason as TEXT, never colour alone", () => {
    mockedUsePauseState.mockReturnValue(stub('running', { refusal }))
    renderWithTheme(<PausePill />)

    const notice = screen.getByTestId('pause-refusal')
    expect(notice).toHaveTextContent('WORLD FROZEN NOT APPLIED')
    expect(notice).toHaveTextContent('this exercise is staged')
    expect(notice).toHaveTextContent('Take the exercise Live first')
  })

  it('is ANNOUNCED without stealing focus (role=status, aria-live=polite)', () => {
    mockedUsePauseState.mockReturnValue(stub('running', { refusal }))
    renderWithTheme(<PausePill />)

    const notice = screen.getByRole('status')
    expect(notice).toHaveAttribute('aria-live', 'polite')
    expect(notice).toHaveAttribute('data-testid', 'pause-refusal')
    expect(document.body).toHaveFocus()
  })

  it('dismisses from the KEYBOARD through a real button', async () => {
    const user = userEvent.setup()
    const dismissRefusal = vi.fn()
    mockedUsePauseState.mockReturnValue(stub('running', { refusal, dismissRefusal }))
    renderWithTheme(<PausePill />)

    const dismiss = screen.getByRole('button', { name: /dismiss the refused pause notice/i })
    dismiss.focus()
    await user.keyboard('{Enter}')

    expect(dismissRefusal).toHaveBeenCalledTimes(1)
  })

  it('still shows the honest RUNNING pill beneath the notice — never WORLD FROZEN', () => {
    mockedUsePauseState.mockReturnValue(stub('running', { refusal }))
    renderWithTheme(<PausePill />)

    expect(screen.getByTestId('pause-pill')).toHaveTextContent('RUNNING')
    expect(screen.getByTestId('pause-pill')).not.toHaveTextContent('WORLD FROZEN')
  })
})

describe('PausePill after the exercise has ended', () => {
  it('says the exercise ended, whatever tier was last recorded, and offers no pause', () => {
    for (const tier of ['running', 'freeze'] as const) {
      mockedUsePauseState.mockReturnValue(stub(tier))
      const { unmount } = renderWithTheme(<PausePill ended />)
      expect(screen.getByTestId('pause-readout')).toHaveTextContent(/^EXERCISE ENDED$/)
      expect(screen.queryByTestId('pause-pill')).not.toBeInTheDocument()
      unmount()
    }
  })
})

describe('PausePill says what Resume does to the AI engine before the press (#1103)', () => {
  async function openWith(overrides: Partial<PauseState>, tier: PauseTier = 'engine') {
    mockedUsePauseState.mockReturnValue(stub(tier, overrides))
    renderWithTheme(<PausePill />)
    await userEvent.setup().click(screen.getByTestId('pause-pill'))
  }

  it.each([
    ['live', /When you resume, the AI engine starts writing again\./],
    ['suggest-only', /starts again in Suggest-only: every draft waits for review/],
    ['stop', /is stopped and stays stopped when you resume/],
    ['unknown', /has not read the AI engine.s state yet/],
  ] as const)('%s', async (engineAfterResume, words) => {
    resetStubSession()
    await openWith({ engineAfterResume, holdsEngine: true })
    // On the Resume button too, so a screen reader hears it with the button.
    expect(screen.getByTestId('pause-resume')).toHaveAccessibleDescription(words)
  })

  it.each([
    'live',
    'suggest-only',
  ] as const)('tells a non-lead that the engine stays stopped (%s before)', async before => {
    setStubSession({ role: 'controller', isLead: false })
    await openWith({ engineAfterResume: before, holdsEngine: true })
    expect(screen.getByTestId('pause-engine-after-resume')).toHaveTextContent(
      'The AI engine stays stopped when you resume. Only the lead controller can start it again.',
    )
    resetStubSession()
  })

  it('a Freeze that never stopped the engine lets it carry on, lead or not', async () => {
    setStubSession({ role: 'controller', isLead: false })
    await openWith({ engineAfterResume: 'live', holdsEngine: false }, 'freeze')
    expect(screen.getByTestId('pause-engine-after-resume')).toHaveTextContent(
      'When you resume, the AI engine starts writing again.',
    )
    resetStubSession()
  })

  it('says nothing when no pause holds the engine', async () => {
    await openWith({ engineAfterResume: null }, 'injects')
    expect(screen.queryByTestId('pause-engine-after-resume')).not.toBeInTheDocument()
  })
})
