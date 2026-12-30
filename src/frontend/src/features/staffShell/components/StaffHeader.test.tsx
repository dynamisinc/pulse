/**
 * features/staffShell/components/StaffHeader.test.tsx
 * ---------------------------------------------------------------------------
 * Story 01 (Staff header) — RTL coverage for the Acceptance Criteria in
 * docs/features/staff-shell/01-staff-header.md:
 *  - renders the brand lockup + exercise identity badge + dual clock pair +
 *    state pill + FOUO classification tag + preview button (and NO presence
 *    group: the roster is empty until a real presence channel exists, and an
 *    empty roster renders nothing — demo-polish C4);
 *  - the identity badge's cell name IS the controller identity's call sign (one
 *    source: the header and the console body cannot disagree — demo-polish C4);
 *  - the identity badge is STATIC during conduct (COR-005) — a Live/active
 *    exercise renders no switcher control of any kind;
 *  - the state pill carries BOTH a dot AND a text label (NFR-001, never
 *    color-only), correctly mapped for every `ExerciseStatus`;
 *  - the Preview-as button reflects/toggles via `previewActive` /
 *    `onTogglePreview` only (story 04 supplies the real behavior), is
 *    keyboard-operable, and is HANDLER-GATED — a surface that wires no
 *    `onTogglePreview` renders no preview control at all, rather than a
 *    focusable, keyboard-reachable button whose click does nothing (WR-003:
 *    a dead control is indistinguishable from a broken feature);
 *  - the scenario clock and wall clock are independently SOURCED (WAVE0-
 *    REVIEW precedent 18: pinned by divergent system-vs-scenario clocks, not
 *    a bare `Date.now` spy) — proves the header never substitutes wall-clock
 *    time for the scenario reading.
 *
 * `@/core/exerciseContext` is mocked at the module boundary (mirrors the
 * existing pattern in `features/participant-shell/chromeConfig.test.tsx` /
 * `shellState.test.tsx`) so each test controls the exercise scope
 * (status/timeZone) directly and synchronously — that seam's own resolution
 * timing is covered by its own test suite. The sibling
 * `StaffHeader.default.test.tsx` covers the REAL, un-mocked
 * `ExerciseContextProvider` (the shipped DEV mock path) per WAVE0-REVIEW
 * precedent 19 (every mock-backed seam ships both a boundary-mocked-branch
 * test and an un-mocked shipped-path test) — mirroring how
 * `exerciseContextResolver.default.test.ts` sits beside
 * `exerciseContextResolver.test.ts`.
 *
 * `StaffHeader` now also calls `useNavigate()` for its sign-out control
 * (feature: login, story 04) — every render needs a Router ancestor. The
 * local `render()` wrapper below (shadowing RTL's own, renamed `rtlRender`)
 * wraps every call site in a real `MemoryRouter` so none of the existing
 * `render(<StaffHeader ... />)` call sites below need to change.
 * `react-router-dom` keeps its real `MemoryRouter` (via `importOriginal`) and
 * only overrides `useNavigate()` with a spy; `@/core/auth`'s `endSession()` is
 * mocked at the module boundary (its own contract — cache clear + logout — is
 * covered by `core/auth/endSession.test.ts`) so this file only asserts that the
 * control CALLS it, never re-tests its internals.
 */
import type { ReactElement, ReactNode } from 'react'
import { act, render as rtlRender, renderHook, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { StaffHeader, STAFF_CLASSIFICATION } from './StaffHeader'
import { useExerciseContext } from '@/core/exerciseContext'
import type { ExerciseScope, ExerciseStatus } from '@/core/exerciseContext'
import { resetExerciseClock, serverExerciseClock, setExerciseClock } from '@/core/clock'
import { endSession } from '@/core/auth'
import { STAFF_LOGIN_PATH } from '@/features/app-shell/constants'
import { STAFF_SIGN_IN_SLUG_KEY } from '@/core/auth/staffSignInSlug'
import { resolveMockControllerIdentity } from '@/features/controller/identity/controllerIdentity'
import { useStaffPresence, useStaffRoleCell } from '../staffHeaderMocks'

vi.mock('@/core/exerciseContext', async () => {
  const { withExerciseScope } = await import('@/core/exerciseContext/mockScope.testUtils')
  return withExerciseScope({
    useExerciseContext: vi.fn(),
  })
})

vi.mock('@/core/auth', () => ({
  endSession: vi.fn(),
}))

// #940: the header's marking reads the exercise's banner setting. These tests pin the layout and
// the default marking, so the setting reads "nothing set" (the FOUO default); the set-text cases
// live in StaffHeader.marking.test.tsx.
vi.mock('../chromeSettings/chromeSettingsService', async importOriginal => ({
  ...(await importOriginal<typeof import('../chromeSettings/chromeSettingsService')>()),
  getChromeSettings: vi.fn(async () => ({
    exerciseId: 'ex-1',
    chromeEnabled: true,
    watermarkEnabled: true,
    topText: null,
    topFg: null,
    topBg: null,
    bottomText: null,
    bottomFg: null,
    bottomBg: null,
  })),
}))

const mockNavigate = vi.fn()
vi.mock('react-router-dom', async importOriginal => {
  const actual = await importOriginal<typeof import('react-router-dom')>()
  return { ...actual, useNavigate: () => mockNavigate }
})

/**
 * Wraps every `render(<StaffHeader ... />)` call site in a real Router and a
 * QueryClientProvider (the identity badge reads the staff assignments).
 */
function render(ui: ReactElement) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>{children}</MemoryRouter>
      </QueryClientProvider>
    )
  }
  return rtlRender(ui, { wrapper: Wrapper })
}

// The identity badge's name is the INTERNAL name from the staff assignments (story 09), not the
// scope's participant-facing name, so the header's assignments must carry the active exercise.
vi.mock('@/features/staff/services/staffAssignmentsService', async importOriginal => {
  const actual =
    await importOriginal<typeof import('@/features/staff/services/staffAssignmentsService')>()
  return {
    ...actual,
    getStaffAssignments: () =>
      Promise.resolve([
        {
          exerciseId: 'ex-test-staff-header-0001',
          exerciseName: 'Bay Shield 2026',
          role: 'controller',
          personId: 'p-1',
          isLead: false,
        },
      ]),
  }
})

const BASE_SCOPE: ExerciseScope = {
  exerciseId: 'ex-test-staff-header-0001',
  exerciseName: 'Bay Shield 2026',
  timeZone: 'UTC',
  status: 'active',
}

const mockEndSession = vi.mocked(endSession)

function mockScope(overrides: Partial<ExerciseScope> = {}) {
  vi.mocked(useExerciseContext).mockReturnValue({ ...BASE_SCOPE, ...overrides })
}

beforeEach(() => {
  mockScope()
  mockEndSession.mockReset()
  mockEndSession.mockResolvedValue(undefined)
  mockNavigate.mockReset()
})

afterEach(() => {
  resetExerciseClock()
  vi.useRealTimers()
})

describe('StaffHeader — renders every required region (AC1)', () => {
  it('renders the brand lockup, identity badge, dual clock pair, state pill, FOUO tag, and preview button', async () => {
    // The preview control is HANDLER-GATED (see the header describe below), so
    // a render that expects it must wire the handler that gives it a behavior.
    render(<StaffHeader surfaceName="Controller Console" onTogglePreview={vi.fn()} />)

    const lockup = screen.getByTestId('staff-header-lockup')
    expect(within(lockup).getByText('PULSE')).toBeInTheDocument()
    expect(within(lockup).getByText('Controller Console')).toBeInTheDocument()

    const badge = screen.getByTestId('staff-header-identity-badge')
    expect(await within(badge).findByText('Bay Shield 2026')).toBeInTheDocument()
    // Exact role/cell string (not a loose substring match) — pins the
    // `${role} · ${cell}` join format the seam (staffHeaderMocks.ts) feeds it.
    // The cell is the controller identity's call sign verbatim (one source).
    expect(within(badge).getByText('CONTROLLER · SIMCELL-1')).toBeInTheDocument()

    expect(screen.getByTestId('staff-header-scenario-clock')).toBeInTheDocument()
    expect(screen.getByTestId('staff-header-wall-clock')).toBeInTheDocument()

    expect(screen.getByTestId('staff-header-state-pill')).toBeInTheDocument()

    expect(screen.getByTestId('staff-header-classification-tag')).toHaveTextContent(STAFF_CLASSIFICATION)
    // Locks the actual persistent SHELL-CONTRACT §1 marking, not just
    // whatever the constant happens to hold.
    expect(STAFF_CLASSIFICATION).toBe('UNCLASSIFIED // FOUO')

    expect(screen.getByRole('button', { name: /preview as participant/i })).toBeInTheDocument()
  })
})

describe('StaffHeader — surfaceName reflects the prop, not a hardcoded lockup value', () => {
  it('renders a different surface name for a different surfaceName prop', () => {
    render(<StaffHeader surfaceName="Evaluator Dashboard" />)

    const lockup = screen.getByTestId('staff-header-lockup')
    expect(within(lockup).getByText('Evaluator Dashboard')).toBeInTheDocument()
    expect(within(lockup).queryByText('Controller Console')).not.toBeInTheDocument()
  })
})

describe('StaffHeader — no faked staff presence (demo-polish C4; contract seam: staffHeaderMocks.ts)', () => {
  it('the presence seam returns an empty roster — nobody is claimed to be online', () => {
    expect(useStaffPresence()).toEqual([])
  })

  it('renders NO presence region at all for the empty roster (no empty labelled group, no avatars)', () => {
    render(<StaffHeader surfaceName="Controller Console" />)

    expect(screen.queryByRole('group', { name: 'Staff presence' })).not.toBeInTheDocument()
    expect(screen.queryByTestId('staff-header-presence')).not.toBeInTheDocument()
    // The old fake colleagues must not be back under any label.
    expect(screen.queryByLabelText(/J\. Okoro/)).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/L\. Park/)).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/\(you\)/)).not.toBeInTheDocument()
  })
})

describe('StaffHeader — one SimCell name (demo-polish C4)', () => {
  it('the header cell line is the controller identity call sign, character for character', () => {
    const callSign = resolveMockControllerIdentity(BASE_SCOPE.exerciseId).callSign
    render(<StaffHeader surfaceName="Controller Console" />)

    const badge = screen.getByTestId('staff-header-identity-badge')
    expect(within(badge).getByText(`CONTROLLER · ${callSign}`)).toBeInTheDocument()
    // No second spelling of the cell name survives anywhere in the header.
    expect(screen.getByTestId('staff-header').textContent).not.toMatch(/SimCell/)
  })

  it('useStaffRoleCell() derives role and cell from the identity seam for ANY exercise', () => {
    mockScope({ exerciseId: 'ex-mock-0001' })
    const { result } = renderHook(() => useStaffRoleCell())

    const identity = resolveMockControllerIdentity('ex-mock-0001')
    expect(result.current).toEqual({ role: identity.role.toUpperCase(), cell: identity.callSign })
    expect(result.current.cell).toBe('SIMCELL-1')
  })
})

describe('StaffHeader — identity badge is STATIC during conduct (COR-005)', () => {
  it('a Live (active) exercise renders no switcher control — the badge is plain, non-interactive text', () => {
    mockScope({ status: 'active' })
    render(<StaffHeader surfaceName="Controller Console" />)

    const badge = screen.getByTestId('staff-header-identity-badge')
    expect(within(badge).queryByRole('button')).not.toBeInTheDocument()
    expect(within(badge).queryByRole('combobox')).not.toBeInTheDocument()
    expect(badge.tagName).not.toBe('BUTTON')
  })

  // The transitional superset story 01a widened `ExerciseStatus` to: the COR-032
  // six plus the legacy four still valid through the transition.
  const ALL_STATUSES: ExerciseStatus[] = [
    'build', 'staged', 'live', 'paused', 'completed', 'archived',
    'scheduled', 'active', 'complete',
  ]

  it.each(ALL_STATUSES)(
    'status "%s" renders no switcher control either (switching UX is out of scope for this story)',
    status => {
      mockScope({ status })
      render(<StaffHeader surfaceName="Controller Console" />)

      const badge = screen.getByTestId('staff-header-identity-badge')
      expect(within(badge).queryByRole('button')).not.toBeInTheDocument()
      expect(within(badge).queryByRole('combobox')).not.toBeInTheDocument()
    },
  )
})

describe('StaffHeader — exercise state pill (NFR-001: never color-only)', () => {
  // Exhaustive by its `Record` type over the widened union — so a status the
  // backend can now emit (COR-032's six) can never render a pill with no text
  // label. The legacy four are aliases of their COR-032 replacement.
  const EXPECTED_LABELS: Record<ExerciseStatus, string> = {
    build: 'BUILD',
    staged: 'STAGED',
    live: 'LIVE',
    paused: 'PAUSED',
    completed: 'ENDEX',
    archived: 'ARCHIVED',
    active: 'LIVE',
    scheduled: 'STAGED',
    complete: 'ENDEX',
  }

  it.each(Object.entries(EXPECTED_LABELS) as Array<[ExerciseStatus, string]>)(
    'status "%s" renders both a dot AND the text label "%s"',
    (status, expectedLabel) => {
      mockScope({ status })
      render(<StaffHeader surfaceName="Controller Console" />)

      const pill = screen.getByTestId('staff-header-state-pill')
      const dot = within(pill).getByTestId('staff-header-state-pill-dot')
      const label = within(pill).getByTestId('staff-header-state-pill-label')

      expect(dot).toBeInTheDocument()
      expect(dot).toHaveAttribute('aria-hidden', 'true')
      expect(label).toHaveTextContent(expectedLabel)
      // The pill's accessible name carries the text label too — a screen
      // reader is never left with color as the only signal.
      expect(pill).toHaveAccessibleName(`Exercise state: ${expectedLabel}`)
      // The pill is a live-region landmark a screen reader can actually find
      // by role (not merely a data-testid hook) — locks in the `role="status"`
      // attribute genuinely registering in the accessibility tree.
      expect(screen.getByRole('status', { name: `Exercise state: ${expectedLabel}` })).toBe(pill)
    },
  )
})

describe('StaffHeader — Preview-as button is driven entirely by props (story 04 out of scope)', () => {
  it('reflects previewActive=false: unpressed, "Preview as participant" label', () => {
    render(
      <StaffHeader surfaceName="Controller Console" previewActive={false} onTogglePreview={vi.fn()} />,
    )

    const button = screen.getByRole('button', { name: /preview as participant/i })
    expect(button).toHaveAttribute('aria-pressed', 'false')
  })

  it('reflects previewActive=true: pressed, "Exit preview" label', () => {
    render(<StaffHeader surfaceName="Controller Console" previewActive onTogglePreview={vi.fn()} />)

    const button = screen.getByRole('button', { name: /exit preview/i })
    expect(button).toHaveAttribute('aria-pressed', 'true')
  })

  it('calls onTogglePreview on click — the header never manages preview state itself', async () => {
    const user = userEvent.setup()
    const onTogglePreview = vi.fn()
    render(
      <StaffHeader
        surfaceName="Controller Console"
        previewActive={false}
        onTogglePreview={onTogglePreview}
      />,
    )

    await user.click(screen.getByRole('button', { name: /preview as participant/i }))

    expect(onTogglePreview).toHaveBeenCalledTimes(1)
  })

  it('renders NO preview control at all when no onTogglePreview handler is supplied (WR-003)', () => {
    // The old contract shipped the button regardless and merely proved the
    // click was a safe no-op. That is exactly the defect: on a surface with no
    // preview capability (the planner workspace; the controller console today)
    // it left a focusable, keyboard-reachable button that answers nothing, so
    // a staff user cannot tell "not available here" from "broken". The control
    // must now be ABSENT — not present-and-inert.
    render(<StaffHeader surfaceName="Exercise Settings" previewActive={false} />)

    expect(screen.queryByTestId('staff-header-preview-toggle')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /preview as participant/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /exit preview/i })).not.toBeInTheDocument()

    // The rest of the header still rendered — this is a gated control, not a
    // header that failed to mount.
    expect(screen.getByTestId('staff-header-lockup')).toBeInTheDocument()
    expect(screen.getByTestId('staff-header-sign-out')).toBeInTheDocument()
  })

  it('renders the preview control, focusable and functional, as soon as a handler IS supplied', async () => {
    const user = userEvent.setup()
    const onTogglePreview = vi.fn()
    render(<StaffHeader surfaceName="Evaluator Dashboard" onTogglePreview={onTogglePreview} />)

    const button = screen.getByTestId('staff-header-preview-toggle')
    expect(button).toBeInTheDocument()

    button.focus()
    expect(document.activeElement).toBe(button)

    await user.click(button)
    expect(onTogglePreview).toHaveBeenCalledTimes(1)
  })

  it('is keyboard-operable: reachable by Tab and activatable with Enter', async () => {
    const user = userEvent.setup()
    const onTogglePreview = vi.fn()
    render(
      <StaffHeader
        surfaceName="Controller Console"
        previewActive={false}
        onTogglePreview={onTogglePreview}
      />,
    )

    await user.tab()
    // Keep tabbing until the preview button (last in DOM order) has focus, or
    // fail loudly rather than silently passing on the wrong element.
    const button = screen.getByRole('button', { name: /preview as participant/i })
    let guard = 0
    while (document.activeElement !== button && guard < 20) {
      await user.tab()
      guard += 1
    }
    expect(document.activeElement).toBe(button)

    await user.keyboard('{Enter}')
    expect(onTogglePreview).toHaveBeenCalledTimes(1)
  })
})

describe('StaffHeader — dual clock pair is Cadence-convention (scenario + wall), independently sourced', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  it('the scenario clock and wall clock render DIFFERENT times when the scenario and system clocks diverge (WAVE0-REVIEW precedent 18)', () => {
    // System (wall) clock: 1999. Scenario clock: 2031. Wildly divergent so a
    // bug that renders wall-clock time for BOTH clocks cannot pass by
    // coincidence.
    vi.setSystemTime(new Date('1999-06-01T08:15:00Z'))
    setExerciseClock({ scenarioNow: () => new Date('2031-11-20T21:42:37Z') })
    mockScope({ timeZone: 'UTC' })

    render(<StaffHeader surfaceName="Controller Console" />)

    const scenarioText = screen.getByTestId('staff-header-scenario-clock').textContent ?? ''
    const wallText = screen.getByTestId('staff-header-wall-clock').textContent ?? ''

    expect(scenarioText).toContain('21:42:37')
    expect(scenarioText).not.toBe(wallText)
    expect(wallText).not.toContain('21:42:37')
  })

  it('the scenario clock renders in the exercise\'s configured IANA time zone, never raw UTC (COR-053)', () => {
    // 20:15:30 UTC is 13:15:30 in America/Los_Angeles (PDT, UTC-7 in July) —
    // proves the clock actually converts through the exercise's configured
    // zone rather than always rendering the underlying UTC instant.
    const scenarioInstant = new Date('2026-07-16T20:15:30Z')
    vi.setSystemTime(scenarioInstant)
    setExerciseClock({ scenarioNow: () => scenarioInstant })
    mockScope({ timeZone: 'America/Los_Angeles' })

    render(<StaffHeader surfaceName="Controller Console" />)

    const scenarioText = screen.getByTestId('staff-header-scenario-clock').textContent ?? ''

    expect(scenarioText).toContain('13:15:30')
    expect(scenarioText).not.toContain('20:15:30')
  })

  it('the wall clock ticks forward on its own (~1s) without the scenario clock needing to change', () => {
    // The wall clock's displayed precision is hour:minute (no seconds), so
    // the system time starts one second before a minute boundary — any test
    // runner's local time zone still rolls its minute/hour digits at that
    // boundary, making the tick observable without depending on the runner's
    // offset.
    vi.setSystemTime(new Date('2026-07-16T10:00:59Z'))
    setExerciseClock({ scenarioNow: () => new Date('2026-07-16T14:30:00Z') })
    mockScope({ timeZone: 'UTC' })

    render(<StaffHeader surfaceName="Controller Console" />)

    const before = screen.getByTestId('staff-header-wall-clock').textContent

    act(() => {
      vi.setSystemTime(new Date('2026-07-16T10:01:00Z'))
      vi.advanceTimersByTime(1000)
    })

    const after = screen.getByTestId('staff-header-wall-clock').textContent
    expect(after).not.toBe(before)
  })
})

describe('StaffHeader — staff world (thumbnail-distinguishability, XC-002)', () => {
  it('renders as plain content with no participant chrome — the navy background/light text is the frame\'s job (story 05), not re-asserted here', () => {
    // StaffHeader lays out the ROW; StaffShellFrame paints the navy chrome
    // (see StaffShellFrame.test.tsx for that coverage). This test only
    // guards that StaffHeader renders standalone without needing the frame.
    render(<StaffHeader surfaceName="Controller Console" />)
    expect(screen.getByTestId('staff-header')).toBeInTheDocument()
  })
})

describe('StaffHeader — primary-emphasis text INHERITS its color rather than hardcoding one (module-header decision 2)', () => {
  it('the PULSE lockup, identity-badge exercise name, and scenario-clock digits pick up an ancestor text color instead of a fixed one', async () => {
    // StaffShellFrame (story 05) is the one that actually paints the navy
    // background + light `textPrimary` on the real header element — this
    // test proves StaffHeader never shortcuts that by hardcoding its own
    // light color on its primary-emphasis text, which would silently stop
    // tracking the frame's color if the frame (or a future consumer) ever
    // painted the header a different color. (The preview-toggle label and
    // secondary/muted text are explicitly `textMuted`-colored in the
    // component, not inherited — this test only covers the elements that
    // actually set no explicit `color`.)
    render(
      <div style={{ color: 'rgb(10, 20, 30)' }}>
        <StaffHeader surfaceName="Controller Console" />
      </div>,
    )

    const pulseLabel = screen.getByText('PULSE')
    const exerciseNameLabel = await screen.findByText('Bay Shield 2026')
    const scenarioClockDigits = screen.queryByTestId('staff-header-scenario-clock-value')

    expect(scenarioClockDigits).not.toBeNull()
    expect(getComputedStyle(pulseLabel).color).toBe('rgb(10, 20, 30)')
    expect(getComputedStyle(exerciseNameLabel).color).toBe('rgb(10, 20, 30)')
    expect(getComputedStyle(scenarioClockDigits as Element).color).toBe('rgb(10, 20, 30)')
  })
})

describe('StaffHeader — sign-out control (feature: login, story 04; COR-012)', () => {
  it('renders a real button with an accessible "Sign out" name', () => {
    render(<StaffHeader surfaceName="Controller Console" />)

    const button = screen.getByRole('button', { name: /sign out/i })
    expect(button.tagName).toBe('BUTTON')
  })

  it('calls the shared endSession() helper, then navigates to the staff sign-in, on click', async () => {
    window.sessionStorage.removeItem(STAFF_SIGN_IN_SLUG_KEY)
    const user = userEvent.setup()
    render(<StaffHeader surfaceName="Controller Console" />)

    await user.click(screen.getByRole('button', { name: /sign out/i }))

    await waitFor(() => expect(mockEndSession).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith(STAFF_LOGIN_PATH))
  })

  it('returns to the org address the tab signed in at (#835)', async () => {
    window.sessionStorage.setItem(STAFF_SIGN_IN_SLUG_KEY, 'county-em')
    const user = userEvent.setup()
    render(<StaffHeader surfaceName="Controller Console" />)

    await user.click(screen.getByRole('button', { name: /sign out/i }))

    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/o/county-em'))
    window.sessionStorage.removeItem(STAFF_SIGN_IN_SLUG_KEY)
  })

  it('is keyboard-operable: reachable by Tab and activatable with Enter', async () => {
    const user = userEvent.setup()
    render(<StaffHeader surfaceName="Controller Console" />)

    const button = screen.getByRole('button', { name: /sign out/i })
    button.focus()
    expect(button).toHaveFocus()

    await user.keyboard('{Enter}')

    await waitFor(() => expect(mockEndSession).toHaveBeenCalledTimes(1))
  })
})

describe('StaffHeader — a scenario clock the server has not started (F4)', () => {
  const notStarted = {
    started: false,
    frozen: false,
    scenarioTime: null,
    serverTime: '2026-07-16T10:00:00.000Z',
  } as const

  afterEach(() => {
    serverExerciseClock.reset()
    resetExerciseClock()
  })

  it('reads "Clock not started" under SCENARIO, never the wall time', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-16T10:00:00Z'))
    setExerciseClock(serverExerciseClock)
    serverExerciseClock.apply(notStarted)
    mockScope({ timeZone: 'UTC' })

    render(<StaffHeader surfaceName="Controller Console" />)

    const slot = screen.getByTestId('staff-header-scenario-clock')
    expect(slot).toHaveTextContent('SCENARIO')
    expect(slot).toHaveTextContent('Clock not started')
    expect(slot).not.toHaveTextContent('10:00:00')
    // The SCENARIO label names the group holding the value (ARIA 1.2: never a <p>).
    expect(screen.getByRole('group', { name: 'SCENARIO' })).toHaveTextContent('Clock not started')
    expect(screen.getByTestId('staff-header-scenario-clock-not-started'))
      .not.toHaveAttribute('aria-labelledby')
  })

  it('shows the scenario time as soon as the server reports the clock started', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-16T10:00:00Z'))
    setExerciseClock(serverExerciseClock)
    serverExerciseClock.apply(notStarted)
    mockScope({ timeZone: 'UTC' })
    render(<StaffHeader surfaceName="Controller Console" />)

    act(() => {
      serverExerciseClock.apply({
        started: true,
        frozen: true,
        scenarioTime: '2033-09-04T08:15:30.000Z',
        serverTime: '2026-07-16T10:00:00.000Z',
      })
    })

    const slot = screen.getByTestId('staff-header-scenario-clock')
    expect(slot).toHaveTextContent('08:15:30')
    expect(slot).not.toHaveTextContent('Clock not started')
  })

  it('shows a neutral --:--:-- before the first read, never the wall time', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-16T10:00:00Z'))
    serverExerciseClock.reset()
    setExerciseClock(serverExerciseClock)
    mockScope({ timeZone: 'UTC' })

    render(<StaffHeader surfaceName="Controller Console" />)

    const group = screen.getByRole('group', { name: 'SCENARIO' })
    expect(screen.getByTestId('staff-header-scenario-clock-pending')).toHaveTextContent('--:--:--')
    expect(group).toHaveTextContent('Checking the scenario clock') // what a screen reader hears
    expect(group).not.toHaveTextContent('10:00:00')
    expect(group).not.toHaveTextContent('Clock not started')
  })

  it('keeps "Clock not started" when Freeze is pressed after a not-started read, until the push', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-16T10:00:00Z'))
    setExerciseClock(serverExerciseClock)
    serverExerciseClock.apply(notStarted)
    mockScope({ timeZone: 'UTC' })
    render(<StaffHeader surfaceName="Controller Console" />)

    act(() => serverExerciseClock.optimisticFreeze())

    const slot = screen.getByTestId('staff-header-scenario-clock')
    expect(slot).toHaveTextContent('Clock not started')
    expect(slot).not.toHaveTextContent('10:00:00')

    // The server starts the clock at the exercise's own scenario start and pushes it, frozen.
    act(() => serverExerciseClock.apply({
      started: true, frozen: true, scenarioTime: '2033-09-04T08:15:30.000Z', serverTime: '2026-07-16T10:00:00.000Z',
    }))
    expect(slot).toHaveTextContent('08:15:30')
    expect(slot).not.toHaveTextContent('Clock not started')
  })

  it('keeps the placeholder when Freeze is pressed before the first read', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-16T10:00:00Z'))
    serverExerciseClock.reset()
    setExerciseClock(serverExerciseClock)
    mockScope({ timeZone: 'UTC' })
    render(<StaffHeader surfaceName="Controller Console" />)

    act(() => serverExerciseClock.optimisticFreeze())

    expect(screen.getByTestId('staff-header-scenario-clock-pending')).toHaveTextContent('--:--:--')
    expect(screen.getByTestId('staff-header-scenario-clock')).not.toHaveTextContent('10:00:00')
  })

  it('goes back to the placeholder when the clock is reset on a session switch', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-16T10:00:00Z'))
    setExerciseClock(serverExerciseClock)
    serverExerciseClock.apply({
      started: true, frozen: true, scenarioTime: '2033-09-04T08:15:30.000Z', serverTime: '2026-07-16T10:00:00.000Z',
    })
    mockScope({ timeZone: 'UTC' })
    render(<StaffHeader surfaceName="Controller Console" />)
    expect(screen.getByTestId('staff-header-scenario-clock')).toHaveTextContent('08:15:30')

    act(() => serverExerciseClock.reset())

    expect(screen.getByTestId('staff-header-scenario-clock-pending')).toBeInTheDocument()
    expect(screen.getByTestId('staff-header-scenario-clock')).not.toHaveTextContent('10:00:00')
  })

  it('keeps the digits on a clock with no server source (mock mode)', () => {
    setExerciseClock({ scenarioNow: () => new Date('2031-11-20T21:42:37Z') })
    mockScope({ timeZone: 'UTC' })

    render(<StaffHeader surfaceName="Controller Console" />)

    expect(screen.getByTestId('staff-header-scenario-clock')).toHaveTextContent('21:42:37')
    expect(screen.queryByTestId('staff-header-scenario-clock-not-started')).not.toBeInTheDocument()
    expect(screen.queryByTestId('staff-header-scenario-clock-pending')).not.toBeInTheDocument()
  })
})
