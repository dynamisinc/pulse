/**
 * features/planner/components/ComplianceChromePanel.header.test.tsx
 * ---------------------------------------------------------------------------
 * #940 (JD-15), AC 2: changing the top banner in Settings → Compliance chrome updates the staff
 * header's classification marking. The panel and the header share one React Query cache, as
 * they do in the planner workspace: the save writes the server's response into the shared key,
 * so the header changes at once, with no second request.
 *
 * Also: the header re-reads the setting every 30 s. That must never wipe a planner's unsaved
 * edit when nothing changed on the server (the form re-syncs only when the data changes, and an
 * identical response keeps the same object).
 */
import type { ReactNode } from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ThemeProvider } from '@mui/material/styles'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cobraTheme } from '@/theme/cobraTheme'
import { StaffHeader } from '@/features/staffShell/components/StaffHeader'
import {
  getChromeSettings,
  updateChromeSettings,
  type ChromeSettings,
  type ChromeSettingsUpdate,
} from '@/features/staffShell/chromeSettings/chromeSettingsService'
import { STAFF_MARKING_REFRESH_MS } from '@/features/staffShell/chromeSettings/useStaffMarking'
import { ComplianceChromePanel } from './ComplianceChromePanel'

vi.mock('@/core/exerciseContext', async () => {
  const { withExerciseScope } = await import('@/core/exerciseContext/mockScope.testUtils')
  return withExerciseScope({
    useExerciseContext: () => ({
      exerciseId: 'ex-test-chrome-header',
      exerciseName: 'Bay Shield 2026',
      timeZone: 'UTC',
      status: 'build',
    }),
  })
})

vi.mock('@/core/auth', () => ({ endSession: vi.fn() }))

vi.mock('@/features/staff/services/staffAssignmentsService', async importOriginal => ({
  ...(await importOriginal<typeof import('@/features/staff/services/staffAssignmentsService')>()),
  getStaffAssignments: () => Promise.resolve([]),
}))

vi.mock('@/features/staffShell/chromeSettings/chromeSettingsService', async importOriginal => ({
  ...(await importOriginal<
    typeof import('@/features/staffShell/chromeSettings/chromeSettingsService')
  >()),
  getChromeSettings: vi.fn(),
  updateChromeSettings: vi.fn(),
}))

const mockGet = vi.mocked(getChromeSettings)
const mockUpdate = vi.mocked(updateChromeSettings)

const SETTINGS: ChromeSettings = {
  exerciseId: 'ex-test-chrome-header',
  chromeEnabled: true,
  watermarkEnabled: true,
  topText: 'UNCLASSIFIED // FOR EXERCISE PURPOSES ONLY',
  topFg: null,
  topBg: null,
  bottomText: null,
  bottomFg: null,
  bottomBg: null,
}

function renderSettingsWithHeader() {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
  })
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>
        <ThemeProvider theme={cobraTheme}>
          <MemoryRouter>{children}</MemoryRouter>
        </ThemeProvider>
      </QueryClientProvider>
    )
  }
  return render(
    <>
      <StaffHeader surfaceName="Exercise Settings" />
      <ComplianceChromePanel />
    </>,
    { wrapper: Wrapper },
  )
}

const tag = () => screen.getByTestId('staff-header-classification-tag')
const topBannerBox = () => screen.getByLabelText('Top banner text')

beforeEach(() => {
  mockGet.mockReset()
  mockUpdate.mockReset()
  // A fresh object on every read, like the network: only equal DATA may keep the form's state.
  mockGet.mockImplementation(async () => ({ ...SETTINGS }))
  mockUpdate.mockImplementation(async (update: ChromeSettingsUpdate) => ({
    ...SETTINGS,
    ...update,
  }))
})

afterEach(() => {
  vi.useRealTimers()
})

describe('Compliance chrome → staff header marking (#940)', () => {
  it('updates the header the moment the planner saves a new top banner', async () => {
    const user = userEvent.setup()
    renderSettingsWithHeader()
    await screen.findByTestId('compliance-chrome-form')
    await waitFor(() => expect(tag()).toHaveTextContent('UNCLASSIFIED // FOR EXERCISE PURPOSES ONLY'))

    await user.clear(topBannerBox())
    await user.type(topBannerBox(), 'EXERCISE // CUSTOMER MARKING')
    await user.click(screen.getByRole('button', { name: /save compliance chrome/i }))

    await waitFor(() => expect(tag()).toHaveTextContent('EXERCISE // CUSTOMER MARKING'))
    // From the save's response: no second read.
    expect(mockGet).toHaveBeenCalledTimes(1)
  })

  it('falls back to FOUO when the planner clears the top banner', async () => {
    const user = userEvent.setup()
    renderSettingsWithHeader()
    await screen.findByTestId('compliance-chrome-form')
    await waitFor(() => expect(tag()).toHaveTextContent('UNCLASSIFIED // FOR EXERCISE PURPOSES ONLY'))

    await user.clear(topBannerBox())
    await user.click(screen.getByRole('button', { name: /save compliance chrome/i }))

    await waitFor(() => expect(tag()).toHaveTextContent('UNCLASSIFIED // FOUO'))
  })

  it('keeps an unsaved edit through the 30-second re-read when nothing changed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    renderSettingsWithHeader()
    await screen.findByTestId('compliance-chrome-form')

    await user.clear(topBannerBox())
    await user.type(topBannerBox(), 'HALF TYPED')

    await act(async () => {
      await vi.advanceTimersByTimeAsync(STAFF_MARKING_REFRESH_MS + 1_000)
    })
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2))

    expect(topBannerBox()).toHaveValue('HALF TYPED')
  })
})
