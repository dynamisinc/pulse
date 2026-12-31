/**
 * test/a11y/staffScreens.a11y.test.tsx
 * ---------------------------------------------------------------------------
 * The accessibility gate for the staff screens (NFR-001, #680): the staff twin of
 * `participantScreens.a11y.test.tsx`. Real routes on mock data; only the session resolver is
 * replaced, so that each screen has the role that opens it.
 */
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ThemeProvider } from '@mui/material/styles'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import type { ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SessionProvider, type SessionRole } from '@/core/auth'
import { ExerciseContextProvider } from '@/core/exerciseContext'
import { staffAlertsMock } from '@/features/controller/alerts'
import { makeStaffAlert } from '@/features/controller/alerts/staffAlerts.testUtils'
import { ControllerConsoleRoute } from '@/features/controller/ControllerConsoleRoute'
import { StaffDirectMessagesRoute } from '@/features/controller/directMessages'
import { resetSessionRole, setSessionRole } from '@/features/controller/lifecycle/lifecycle.sessionKit.testUtils'
import { StartExerciseDialog } from '@/features/controller/lifecycle/StartExerciseDialog'
import { ExerciseReportPage } from '@/features/controller/report/pages/ExerciseReportPage'
import { mockReportFor, filtersFromParams } from '@/features/controller/report/services/reportMock'
import { EvaluatorDashboardRoute } from '@/features/evaluator/EvaluatorDashboardRoute'
import { StaffSignInPage } from '@/features/login/pages/StaffSignInPage'
import { StaffWorkAccountPage } from '@/features/login/pages/StaffWorkAccountPage'
import { ExerciseManagementPage } from '@/features/exerciseLifecycleAdmin/pages/ExerciseManagementPage'
import { StaffNavigationProvider } from '@/features/app-shell'
import { PageHelpButton } from '@/features/help/PageHelpButton'
import { StaffWelcomeCard } from '@/features/help/StaffWelcomeCard'
import { STAFF_ROUTE_REGISTRY } from '@/features/staff/staffRouteRegistry'
import { PlannerWorkspaceRoute } from '@/features/planner'
import { postStore } from '@/features/social/services/postStore'
import { api } from '@/core/services/api'
import { cobraTheme } from '@/theme/cobraTheme'
import { seriousAxeViolations } from '../axe'

// Whole-console renders plus axe are slow on a loaded box.
vi.setConfig({ testTimeout: 60_000 })

vi.mock('@/core/auth/sessionResolver', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/auth/sessionResolver')>()),
  resolveSession: (await import('@/features/controller/lifecycle/lifecycle.sessionKit.testUtils'))
    .resolveSession,
}))

beforeEach(() => {
  postStore.resetForTests({ withDemoFixtures: true })
  // jsdom has no matchMedia: answer as a 1440px desktop.
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: 1440 >= Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? Infinity),
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }))
})

afterEach(() => {
  resetSessionRole()
  staffAlertsMock.set([])
  postStore.resetForTests()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function renderStaff(surface: ReactElement, role: SessionRole = 'controller') {
  setSessionRole(role)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <ExerciseContextProvider>
        <SessionProvider>
          <MemoryRouter initialEntries={['/staff']}>{surface}</MemoryRouter>
        </SessionProvider>
      </ExerciseContextProvider>
    </QueryClientProvider>,
  )
}

describe('staff screens: no serious or critical axe violation', () => {
  it('staff sign in, inside a main landmark', async () => {
    renderStaff(<StaffSignInPage />)
    expect(await screen.findByRole('main')).toBeInTheDocument()
    expect(await seriousAxeViolations(document.body)).toEqual([])
  })

  it('back from a work account, with something wrong', async () => {
    renderStaff(<StaffWorkAccountPage />)
    expect(await screen.findByRole('main')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(await seriousAxeViolations(document.body)).toEqual([])
  })

  it('controller console: live world, run sheet and review queue', async () => {
    renderStaff(<ControllerConsoleRoute />)
    await screen.findByTestId('controller-console')
    expect(await screen.findByTestId('run-sheet-panel')).toBeInTheDocument()
    expect(await seriousAxeViolations(document.body)).toEqual([])
  })

  it('the dialog that starts the exercise, before its scheduled time', async () => {
    renderStaff(
      <ThemeProvider theme={cobraTheme}>
        <StartExerciseDialog
          exerciseName="Coastal Surge"
          pending={false}
          error="The exercise could not be started."
          onConfirm={() => undefined}
          onCancel={() => undefined}
        />
      </ThemeProvider>,
    )
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    expect(await seriousAxeViolations(document.body)).toEqual([])
  })

  it('controller console with an active alert, and the dialog that clears it', async () => {
    staffAlertsMock.set([makeStaffAlert(), makeStaffAlert({ id: 'alert-2', severity: 'emergency' })])
    renderStaff(<ControllerConsoleRoute />)
    const [clear] = await screen.findAllByRole('button', { name: /^Clear alert/ })
    expect(await seriousAxeViolations(document.body)).toEqual([])
    await userEvent.setup({ delay: null }).click(clear as HTMLElement)
    expect(await screen.findByRole('dialog', { name: 'Clear this alert?' })).toBeInTheDocument()
    expect(await seriousAxeViolations(document.body)).toEqual([])
  })

  it.each([false, true])('the help panel of a page (in the toolstrip: %s)', async inToolstrip => {
    renderStaff(
      <ThemeProvider theme={cobraTheme}>
        <StaffNavigationProvider
          registry={STAFF_ROUTE_REGISTRY.map(entry => ({ ...entry, path: '/staff' })).slice(0, 1)}
          role="planner"
        >
          <main><PageHelpButton inToolstrip={inToolstrip} /></main>
        </StaffNavigationProvider>
      </ThemeProvider>,
      'planner',
    )
    await userEvent.setup({ delay: null }).click(await screen.findByRole('button', { name: /^Help: / }))
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    expect(await seriousAxeViolations(document.body)).toEqual([])
  })

  it('the welcome card of a first visit', async () => {
    renderStaff(
      <ThemeProvider theme={cobraTheme}>
        <StaffNavigationProvider
          registry={STAFF_ROUTE_REGISTRY.map(entry => ({ ...entry, path: '/staff' })).slice(0, 1)}
          role="planner"
        >
          <StaffWelcomeCard />
        </StaffNavigationProvider>
      </ThemeProvider>,
      'planner',
    )
    expect(await screen.findByTestId('staff-welcome-card')).toBeInTheDocument()
    expect(await seriousAxeViolations(document.body)).toEqual([])
  })

  it('the persona picker opened with Ctrl+K', async () => {
    renderStaff(<ControllerConsoleRoute />)
    await screen.findByTestId('controller-console')
    await userEvent.setup({ delay: null }).keyboard('{Control>}k{/Control}')
    // Each row holds two controls (choose, pin), so the results are a grid the search box owns.
    expect(await screen.findByRole('combobox', { name: 'Search personas' }))
      .toHaveAttribute('aria-controls', screen.getByRole('grid', { name: 'Personas' }).id)
    await screen.findAllByRole('row')
    expect(await seriousAxeViolations(document.body)).toEqual([])
  })

  it('exercise report', async () => {
    const get = api.get.bind(api)
    vi.spyOn(api, 'get').mockImplementation((url, config) => url.includes('report')
      ? Promise.resolve({ data: mockReportFor(filtersFromParams(config?.params)), status: 200 })
      : get(url, config))
    renderStaff(<ExerciseReportPage />)
    expect(await screen.findByRole('group', { name: 'Inject response times table' }))
      .toHaveAttribute('tabindex', '0')
    expect(await seriousAxeViolations(document.body)).toEqual([])
  })

  it.each(['controller', 'evaluator'] as const)('direct messages: %s', async role => {
    renderStaff(<StaffDirectMessagesRoute />, role)
    const rows = await screen.findAllByTestId(/^dm-row-/)
    await userEvent.setup({ delay: null }).click(rows[0] as HTMLElement)
    expect((await screen.findAllByTestId(/^dm-message-/)).length).toBeGreaterThan(0)
    expect(await seriousAxeViolations(document.body)).toEqual([])
  })

  it('planner exercise settings', async () => {
    renderStaff(<PlannerWorkspaceRoute />, 'planner')
    // The form, not the page heading, which is there while the settings load too.
    expect(await screen.findByRole('textbox', { name: /^exercise name/i })).toBeInTheDocument()
    expect(await seriousAxeViolations(document.body)).toEqual([])
  })

  it('exercise settings: the brand, with the sign-in page preview', async () => {
    const user = userEvent.setup({ delay: null })
    renderStaff(<PlannerWorkspaceRoute />, 'planner')
    await user.click(await screen.findByTestId('exercise-config-nav-theming'))
    expect(await screen.findByRole('img', { name: /preview of the participant/i })).toBeInTheDocument()
    expect(await seriousAxeViolations(document.body)).toEqual([])
  })

  it('exercise settings: the sign-in methods, with a problem showing', async () => {
    const user = userEvent.setup({ delay: null })
    renderStaff(<PlannerWorkspaceRoute />, 'planner')
    await user.click(await screen.findByTestId('exercise-config-nav-sign-in-methods'))
    for (const name of ['Personal link', 'Today\u2019s word', 'Password']) {
      await user.click(await screen.findByRole('checkbox', { name }))
    }
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(await seriousAxeViolations(document.body)).toEqual([])
  })

  it('exercise management, and the dialog that deletes an exercise', async () => {
    const user = userEvent.setup()
    renderStaff(<ThemeProvider theme={cobraTheme}><ExerciseManagementPage /></ThemeProvider>, 'orgAdmin')
    await user.click(await screen.findByRole('button', { name: /^Delete / }))
    expect(await screen.findByTestId('delete-exercise-dialog')).toBeInTheDocument()
    expect(await seriousAxeViolations(document.body)).toEqual([])
  })

  it('the dialog that restores an archived exercise', async () => {
    const user = userEvent.setup()
    renderStaff(<ThemeProvider theme={cobraTheme}><ExerciseManagementPage /></ThemeProvider>, 'orgAdmin')
    const archive = (await screen.findAllByRole('button', { name: /^Archive / }))
      .find(button => !button.hasAttribute('disabled'))
    await user.click(archive as HTMLElement)
    await user.click(await screen.findByTestId('archive-exercise-confirm'))
    await user.click(await screen.findByRole('button', { name: /^Restore / }))
    expect(await screen.findByTestId('restore-exercise-dialog')).toBeInTheDocument()
    expect(await seriousAxeViolations(document.body)).toEqual([])
  })

  it('the dialog that resets an exercise', async () => {
    const user = userEvent.setup()
    renderStaff(<ThemeProvider theme={cobraTheme}><ExerciseManagementPage /></ThemeProvider>, 'orgAdmin')
    await user.click(await screen.findByRole('button', { name: 'Reset Ridgeline Wildfire TTX' }))
    expect(await screen.findByText(/412 posts/)).toBeInTheDocument()
    expect(await seriousAxeViolations(document.body)).toEqual([])
  })

  it.each(['LIVE', 'TIMELINE', 'REPLAY', 'METRICS'])('evaluator dashboard: %s', async tab => {
    renderStaff(<EvaluatorDashboardRoute />, 'evaluator')
    const button = await screen.findByRole('button', { name: tab })
    await userEvent.setup({ delay: null }).click(button)
    expect(button).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('heading', { level: 1, name: 'Evaluator dashboard' }))
      .toBeInTheDocument()
    // The timeline reads its rows: check it with them drawn, not while it loads.
    if (tab === 'TIMELINE') {
      expect((await screen.findAllByTestId(/^timeline-row-/)).length).toBeGreaterThan(0)
    }
    expect(await seriousAxeViolations(document.body)).toEqual([])
  })

  it('evaluator replay can be moved with the keyboard', async () => {
    renderStaff(<EvaluatorDashboardRoute />, 'evaluator')
    const user = userEvent.setup({ delay: null })
    await user.click(await screen.findByRole('button', { name: 'REPLAY' }))
    const slider = screen.getByRole('slider', { name: 'Replay position' })
    expect(slider).toHaveAccessibleDescription(/no exercise time passed here/i)
    slider.focus()
    await user.keyboard('{Home}')
    expect(slider).toHaveAttribute('aria-valuenow', '0')
    await user.keyboard('{ArrowRight}{PageUp}')
    expect(slider).toHaveAttribute('aria-valuenow', '6')
    await user.keyboard('{End}{ArrowRight}')
    expect(slider).toHaveAttribute('aria-valuenow', slider.getAttribute('aria-valuemax'))
  })

  it('Space presses a focused bookmark instead of toggling playback', async () => {
    renderStaff(<EvaluatorDashboardRoute />, 'evaluator')
    const user = userEvent.setup({ delay: null })
    await user.click(await screen.findByRole('button', { name: 'REPLAY' }))
    const slider = screen.getByRole('slider', { name: 'Replay position' })
    const bookmark = screen.getAllByText('⚑').find(el => el.tagName === 'BUTTON')
    if (bookmark === undefined) throw new Error('no bookmark on the replay track')
    slider.focus()
    await user.keyboard('{Home}')
    expect(slider).toHaveAttribute('aria-valuenow', '0')
    bookmark.focus()
    await user.keyboard(' ')
    expect(slider).not.toHaveAttribute('aria-valuenow', '0')
  })

  it('an evaluator can open a storyline with the keyboard', async () => {
    renderStaff(<EvaluatorDashboardRoute />, 'evaluator')
    const user = userEvent.setup({ delay: null })
    const tile = await screen.findByRole('button', { name: 'Boil Advisory' })
    tile.focus()
    await user.keyboard('{Enter}')
    expect(screen.getByRole('button', { name: 'TIMELINE' })).toHaveAttribute('aria-pressed', 'true')
  })
})
