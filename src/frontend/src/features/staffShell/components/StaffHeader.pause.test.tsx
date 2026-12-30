/**
 * #1103: every staff page names the pause state on the header pill, not only the console.
 */
import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExerciseStatus } from '@/core/exerciseContext'
import { fetchPauseTier } from '@/features/controller/services/livePauseTierActions'
import { StaffHeader, type StaffHeaderProps } from './StaffHeader'
import { pauseStatePillConfig } from './statePillConfig'

let status: ExerciseStatus = 'live'

vi.mock('@/core/config/mockData', () => ({ USE_MOCK_DATA: false }))
vi.mock('@/core/exerciseContext', async () => {
  const { withExerciseScope } = await import('@/core/exerciseContext/mockScope.testUtils')
  return withExerciseScope({
    useExerciseContext: () => ({
      exerciseId: 'ex-test-staff-header-pause',
      exerciseName: 'Bay Shield 2026',
      timeZone: 'UTC',
      status,
    }),
  })
})
vi.mock('@/core/auth', () => ({ endSession: vi.fn() }))
vi.mock('@/features/staff/services/staffAssignmentsService', async importOriginal => ({
  ...(await importOriginal<typeof import('@/features/staff/services/staffAssignmentsService')>()),
  getStaffAssignments: () => Promise.resolve([]),
}))
vi.mock('../chromeSettings/chromeSettingsService', async importOriginal => ({
  ...(await importOriginal<typeof import('../chromeSettings/chromeSettingsService')>()),
  getChromeSettings: vi.fn(async () => ({ topText: null })),
}))
vi.mock('@/features/controller/services/livePauseTierActions', () => ({ fetchPauseTier: vi.fn() }))

const mockedFetch = vi.mocked(fetchPauseTier)

function renderHeader(props: Partial<StaffHeaderProps> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <StaffHeader surfaceName="Channel content" {...props} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  status = 'live'
  mockedFetch.mockReset()
})

describe('StaffHeader pause state', () => {
  it.each([
    ['injects', 'INJECTS PAUSED'],
    ['engine', 'ENGINE PAUSED'],
    ['freeze', 'WORLD FROZEN'],
  ] as const)('shows %s as %s on a page without the pause control', async (tier, label) => {
    mockedFetch.mockResolvedValue({ tier, clockFrozen: tier === 'freeze' })
    renderHeader()
    expect(await screen.findByText(label)).toBeInTheDocument()
    expect(screen.queryByText('LIVE')).not.toBeInTheDocument()
  })

  it.each([
    ['running', { tier: 'running', clockFrozen: false }],
    ['a freeze that never reached the clock', { tier: 'freeze', clockFrozen: false }],
  ] as const)('stays LIVE for %s', async (_name, answer) => {
    mockedFetch.mockResolvedValue(answer)
    renderHeader()
    await waitFor(() => expect(mockedFetch).toHaveBeenCalled())
    expect(await screen.findByText('LIVE')).toBeInTheDocument()
  })

  it('stays LIVE when the read fails', async () => {
    mockedFetch.mockRejectedValue(new Error('offline'))
    renderHeader()
    await waitFor(() => expect(mockedFetch).toHaveBeenCalled())
    expect(screen.getByText('LIVE')).toBeInTheDocument()
  })

  it('does not ask once the exercise has ended: ENDEX is never hidden by an old pause', () => {
    status = 'completed'
    renderHeader()
    expect(screen.getByText('ENDEX')).toBeInTheDocument()
    expect(mockedFetch).not.toHaveBeenCalled()
  })

  it('leaves the pill to a page that owns the pause control', () => {
    renderHeader({ stateOverride: null }).unmount()
    renderHeader({ stateOverride: pauseStatePillConfig('ENGINE PAUSED') })
    expect(screen.getByText('ENGINE PAUSED')).toBeInTheDocument()
    expect(mockedFetch).not.toHaveBeenCalled()
  })
})
