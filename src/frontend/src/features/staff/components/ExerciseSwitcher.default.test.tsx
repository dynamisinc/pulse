/**
 * features/staff/components/ExerciseSwitcher.default.test.tsx
 * ---------------------------------------------------------------------------
 * Coverage for the SHIPPED default path: `ExerciseSwitcher` rendered under the
 * REAL, un-mocked `ExerciseContextProvider` (the Wave-0 DEV mock resolution)
 * AND the real, un-mocked `staffAssignmentsService` mock seam. The sibling
 * `ExerciseSwitcher.test.tsx` mocks both module boundaries to exercise every
 * branch deterministically; this file is the only one that runs what the app
 * actually executes today with NO backend (mirrors
 * `StaffHeader.default.test.tsx` — WAVE0-REVIEW precedent 19). Deliberately
 * does NOT mock `@/core/exerciseContext`, `../services/staffAssignmentsService`,
 * or `@/core/services/api`.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ThemeProvider } from '@mui/material/styles'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { cobraTheme } from '@/theme/cobraTheme'
import { ExerciseContextProvider } from '@/core/exerciseContext'
import { realtimeConnection } from '@/core/realtime/connection'
import { ExerciseSwitcher } from './ExerciseSwitcher'
import { resetSetActiveExerciseForTests } from '../hooks/useSetActiveExercise'

// A switch stops the hub and, on success, reloads the page (#856): spy the connection and
// stub `window.location.assign` so no real navigation or negotiate happens.
const originalLocation = window.location
let assignSpy: ReturnType<typeof vi.fn>

beforeEach(() => {
  resetSetActiveExerciseForTests() // the reload latch is module state: a stubbed reload would leak
  vi.spyOn(realtimeConnection, 'beginExerciseSwitch').mockResolvedValue()
  vi.spyOn(realtimeConnection, 'endExerciseSwitch').mockImplementation(() => {})
  vi.spyOn(realtimeConnection, 'stop').mockResolvedValue()
  vi.spyOn(realtimeConnection, 'start').mockResolvedValue()
  assignSpy = vi.fn()
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...originalLocation, assign: assignSpy },
  })
})

afterEach(() => {
  Object.defineProperty(window, 'location', { configurable: true, value: originalLocation })
  vi.restoreAllMocks()
})

function renderShipped() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider theme={cobraTheme}>
        <ExerciseContextProvider>
          <ExerciseSwitcher />
        </ExerciseContextProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  )
}

describe('ExerciseSwitcher — shipped default (real ExerciseContextProvider + real mock seam)', () => {
  it('lists the canned assignments and marks the mock-resolved exercise ACTIVE', async () => {
    renderShipped()

    const list = await screen.findByTestId('exercise-switcher-list')
    expect(within(list).getByText('Coastal Surge (Mock Exercise)')).toBeInTheDocument()
    expect(within(list).getByText('Ridgeline Wildfire TTX')).toBeInTheDocument()
    expect(within(list).getByText('Harbor Freeze Tabletop')).toBeInTheDocument()

    const activeRow = screen.getByTestId('exercise-switcher-row-ex-mock-0001')
    expect(activeRow).toHaveAttribute('aria-current', 'true')
    expect(within(activeRow).getByText('ACTIVE')).toBeInTheDocument()
  })

  it('switching to another canned assignment stops the hub and reloads (the mock seam keeps the marker where it is)', async () => {
    const user = userEvent.setup()
    renderShipped()

    const switchButton = await screen.findByTestId('exercise-switcher-switch-button-ex-mock-0002')
    await user.click(switchButton)

    // The page reloads into the staff root; in mock mode the reloaded console re-resolves to the
    // same canned exercise, so the switch looks like a no-op here (a mock-seam gap, see the
    // ExerciseSwitcher header).
    await waitFor(() => expect(assignSpy).toHaveBeenCalledWith('/staff'))
    expect(realtimeConnection.beginExerciseSwitch).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('exercise-switcher-switching')).toBeInTheDocument()
    expect(screen.queryByTestId('exercise-switcher-switch-success')).not.toBeInTheDocument()
    expect(screen.getByTestId('exercise-switcher-row-ex-mock-0001')).toHaveAttribute(
      'aria-current',
      'true',
    )
  })
})
