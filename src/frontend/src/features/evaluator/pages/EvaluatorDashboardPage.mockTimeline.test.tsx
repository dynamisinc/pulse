/**
 * Mock build (story 06): the Timeline tab renders story-05-shaped mock rows through the real hook
 * and row components, and keeps the mock-only STORYLINE filter, bookmarks and View in situ.
 */
import { describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ThemeProvider } from '@mui/material/styles'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cobraTheme } from '@/theme/cobraTheme'
import { ToolstripProvider } from '@/features/staffShell/toolRegistry'
import { mockTimelinePage } from '../services/timelineMock'
import { EvaluatorDashboardPage } from './EvaluatorDashboardPage'

vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-mock-0001', timeZone: 'America/New_York' }),
}))

describe('EvaluatorDashboardPage in a mock build — Timeline', () => {
  it('serves mock rows through the shared path and keeps the mock-only features', async () => {
    const user = userEvent.setup()
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ThemeProvider theme={cobraTheme}>
          <ToolstripProvider>
            <EvaluatorDashboardPage />
          </ToolstripProvider>
        </ThemeProvider>
      </QueryClientProvider>,
    )
    await user.click(screen.getByRole('button', { name: 'TIMELINE' }))

    const first = await screen.findByTestId('timeline-row-evt-0-4')
    expect(within(first).getByTestId('timeline-scenario-time')).toHaveTextContent('2:24 PM')
    expect(screen.getByRole('group', { name: 'STORYLINE' })).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /view in situ/i }).length).toBeGreaterThan(0)

    await user.click(screen.getByRole('button', { name: 'Millbrook Rumor' }))
    expect(screen.queryByTestId('timeline-row-evt-0-4')).not.toBeInTheDocument()
    expect(screen.getAllByText('TAKEN DOWN').length).toBeGreaterThan(0)
  })

  it('filters and pages like the endpoint', () => {
    expect(mockTimelinePage({}).items.some(item => item.origin === 'noise')).toBe(false)
    expect(mockTimelinePage({ includeNoise: true }).items.some(i => i.origin === 'noise')).toBe(true)
    const newest = mockTimelinePage({ limit: 3 })
    const older = mockTimelinePage({ limit: 3, before: newest.nextBefore })
    const seen = new Set(newest.items.map(item => item.id))
    expect(older.items).toHaveLength(3)
    expect(older.items.some(item => seen.has(item.id))).toBe(false)
  })

  it('writes rows as the server does', () => {
    const { items } = mockTimelinePage({ includeNoise: true })
    for (const item of items) {
      expect(item.scenarioTime).toMatch(/-04:00$/)
      expect(item.wallClockTime ?? '+00:00').toMatch(/\+00:00$/)
      expect(item.personaHandle ?? '').not.toContain('@')
      const isPost = item.kind === 'post' || item.kind === 'reply'
      expect(item.mediaCount === null).toBe(!isPost)
    }
    expect(items.some(item => item.actorName === null)).toBe(true)
    const system = mockTimelinePage({ channel: ['system'] }).items
    expect(system.some(item => item.kind === 'inject_fired')).toBe(true)
  })
})
