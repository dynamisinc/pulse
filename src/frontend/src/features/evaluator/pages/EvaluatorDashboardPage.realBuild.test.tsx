/**
 * Real (non-mock) build of the evaluator dashboard (story 06): the live Timeline and nothing else.
 * The mock build's four views and tools are covered by the integration test beside this one and
 * by `EvaluatorDashboardPage.mockTimeline.test.tsx`.
 */
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { ThemeProvider } from '@mui/material/styles'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cobraTheme } from '@/theme/cobraTheme'
import { api } from '@/core/services/api'
import { ToolstripProvider } from '@/features/staffShell/toolRegistry'
import { Toolstrip } from '@/features/staffShell/components/Toolstrip'
import { seriousAxeViolations } from '@/test/axe'
import { page, row } from '../timeline.testKit'
import { EvaluatorDashboardPage } from './EvaluatorDashboardPage'

vi.mock('@/core/config/mockData', () => ({ USE_MOCK_DATA: false }))
vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-a', timeZone: 'America/New_York' }),
}))
vi.mock('@/core/services/api', () => ({ api: { get: vi.fn() } }))

describe('EvaluatorDashboardPage in a real build', () => {
  it('has a level 1 heading and no serious axe violation with rows loaded', async () => {
    const flags = row('x', 0).flags
    vi.mocked(api.get).mockResolvedValue({
      data: page([
        row('b', 2, { actingHumanName: 'D. Reyes', personaHandle: 'FulcoEM', mediaCount: 1 }),
        row('a', 1, { flags: { ...flags, takenDown: true, preStart: true } }),
      ], 'more'),
    })
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ThemeProvider theme={cobraTheme}>
          <ToolstripProvider>
            <EvaluatorDashboardPage />
          </ToolstripProvider>
        </ThemeProvider>
      </QueryClientProvider>,
    )

    expect(await screen.findByTestId('timeline-row-b')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: 'Evaluator dashboard' }))
      .toBeInTheDocument()
    expect(await seriousAxeViolations(document.body)).toEqual([])
  }, 60_000)

  it('shows only the read-only Timeline: no tabs, tools, toggle, shortcuts or mock rows', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: page([]) })
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ThemeProvider theme={cobraTheme}>
          <ToolstripProvider>
            <Toolstrip />
            <EvaluatorDashboardPage />
          </ToolstripProvider>
        </ThemeProvider>
      </QueryClientProvider>,
    )

    expect(await screen.findByText(/No events to show yet \(noise hidden/)).toBeInTheDocument()
    expect(screen.getByText(/Read-only — evaluators observe/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^(live|timeline|replay|metrics)$/i }))
      .not.toBeInTheDocument()
    expect(screen.queryByTestId('toolstrip-tool-annotations')).not.toBeInTheDocument()
    expect(screen.queryByTestId('toolstrip-tool-aar-export')).not.toBeInTheDocument()
    expect(screen.queryByText(/pre-e8|live-storm|projector/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/Marisol|Fairhaven/)).not.toBeInTheDocument()

    fireEvent.keyDown(window, { key: 'b' })
    fireEvent.keyDown(window, { key: ' ' })
    expect(screen.queryByText(/ANNOTAT|OBSERVATION/i)).not.toBeInTheDocument()
  })
})
