import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ThemeProvider } from '@mui/material/styles'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { StaffNavigationProvider, type StaffSurfaceRole } from '@/features/app-shell'
import { STAFF_ROUTE_REGISTRY } from '@/features/staff/staffRouteRegistry'
import { cobraTheme } from '@/theme/cobraTheme'
import { StaffWelcomeCard } from './StaffWelcomeCard'
import { showTipsAgain } from './dismissedTips'
import { WELCOME } from './welcomeContent'

const status = vi.hoisted(() => ({ current: 'build' }))
vi.mock('@/core/exerciseContext', async original => ({
  ...await original<object>(),
  useResolvedScope: () => ({ kind: 'exercise', scope: { status: status.current } }),
}))

const page = (path: string, role: StaffSurfaceRole) => (
  <MemoryRouter initialEntries={[path]}>
    <StaffNavigationProvider registry={STAFF_ROUTE_REGISTRY} role={role}>
      <ThemeProvider theme={cobraTheme}><StaffWelcomeCard /></ThemeProvider>
      <div role="main" />
    </StaffNavigationProvider>
  </MemoryRouter>
)
const show = (path: string, role: StaffSurfaceRole) => render(page(path, role))
const card = () => screen.queryByTestId('staff-welcome-card')

afterEach(() => {
  act(showTipsAgain)
  status.current = 'build'
})

describe('StaffWelcomeCard', () => {
  it.each([
    ['orgAdmin', '/staff/exercises'],
    ['planner', '/staff/plan'],
    ['controller', '/staff/console'],
    ['evaluator', '/staff/evaluate'],
  ] as const)('greets the %s on their first page, with every shortcut open to them', (role, path) => {
    show(path, role)
    expect(screen.getByRole('region', { name: WELCOME[role].headline })).toBeInTheDocument()
    expect(screen.getAllByRole('link')).toHaveLength(WELCOME[role].shortcuts.length)
  })

  it('shows on no other page', () => {
    show('/staff/console', 'planner')
    expect(card()).toBeNull()
  })

  it('closes with the keyboard, stays closed after a reload, and comes back when asked', async () => {
    const user = userEvent.setup()
    const { unmount } = show('/staff/plan', 'planner')
    screen.getByRole('button', { name: 'Got it' }).focus()
    await user.keyboard('{Enter}')
    expect(card()).toBeNull()
    expect(screen.getByRole('main')).toHaveFocus()
    expect(window.localStorage.getItem('pulse:dismissed:welcome:planner')).toBe('1')

    unmount()
    show('/staff/plan', 'planner')
    expect(card()).toBeNull()

    act(showTipsAgain)
    expect(card()).toBeInTheDocument()
  })

  it('stays put when the exercise starts, so nothing moves under the controller\'s pointer', () => {
    const { rerender } = show('/staff/console', 'controller')
    status.current = 'live'
    rerender(page('/staff/console', 'controller'))
    expect(card()).toBeInTheDocument()
  })

  it.each([['build', true], ['staged', true], ['live', false], ['paused', false], ['completed', false]])(
    'for the controller, in %s: shown is %s', (state, shown) => {
      status.current = state
      show('/staff/console', 'controller')
      expect(card() !== null).toBe(shown)
    })
})
