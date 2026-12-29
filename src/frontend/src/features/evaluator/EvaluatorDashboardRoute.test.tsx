/**
 * The participant-admin flyout's roster is a canned fixture: the evaluator route mounts it in mock
 * builds only (evaluation-timeline story 06).
 */
import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { ThemeProvider } from '@mui/material/styles'
import { cobraTheme } from '@/theme/cobraTheme'
import { EvaluatorDashboardRoute } from './EvaluatorDashboardRoute'

const build = vi.hoisted(() => ({ mock: false }))

vi.mock('@/core/config/mockData', () => ({
  get USE_MOCK_DATA() {
    return build.mock
  },
}))
vi.mock('@/features/staffShell/components/StaffHeader', () => ({ StaffHeader: () => null }))
vi.mock('@/features/staffShell/components/ParticipantAdminFlyout', () => ({
  ParticipantAdminFlyout: () => <div data-testid="participant-admin-flyout" />,
}))
vi.mock('./pages/EvaluatorDashboardPage', () => ({
  EvaluatorDashboardPage: () => <div data-testid="dashboard" />,
}))

const renderRoute = () => render(
  <ThemeProvider theme={cobraTheme}>
    <EvaluatorDashboardRoute />
  </ThemeProvider>,
)

describe('EvaluatorDashboardRoute', () => {
  it('does not mount the participant-admin flyout in a real build', () => {
    build.mock = false
    renderRoute()
    expect(screen.getByTestId('dashboard')).toBeInTheDocument()
    expect(screen.queryByTestId('participant-admin-flyout')).not.toBeInTheDocument()
  })

  it('mounts it in a mock build', () => {
    build.mock = true
    renderRoute()
    expect(screen.getByTestId('participant-admin-flyout')).toBeInTheDocument()
  })
})
