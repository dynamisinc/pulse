/**
 * features/staffShell/components/StaffHeader.marking.test.tsx
 * ---------------------------------------------------------------------------
 * #940 (JD-15): the staff header's classification tag shows the exercise's top banner text from
 * Settings → Compliance chrome. Long text is cut with an ellipsis at a set width (narrower below
 * 1280px); the whole text stays in the DOM, for screen readers, and in the hover title. The
 * fallback rules (unset, loading, failed, org scope) are covered by `useStaffMarking.test.tsx`;
 * the FOUO default in the header by `StaffHeader.test.tsx`.
 */
import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  StaffHeader,
  STAFF_MARKING_MAX_WIDTH_PX,
  STAFF_MARKING_MAX_WIDTH_TABLET_PX,
} from './StaffHeader'
import { setViewport } from '../tabletTestUtils'

vi.mock('@/core/exerciseContext', async () => {
  const { withExerciseScope } = await import('@/core/exerciseContext/mockScope.testUtils')
  return withExerciseScope({
    useExerciseContext: () => ({
      exerciseId: 'ex-test-staff-header-marking',
      exerciseName: 'Bay Shield 2026',
      timeZone: 'UTC',
      status: 'active',
    }),
  })
})

vi.mock('@/core/auth', () => ({ endSession: vi.fn() }))

vi.mock('@/features/staff/services/staffAssignmentsService', async importOriginal => ({
  ...(await importOriginal<typeof import('@/features/staff/services/staffAssignmentsService')>()),
  getStaffAssignments: () => Promise.resolve([]),
}))

/** A banner far wider than the tag, to exercise the ellipsis. */
const LONG_MARKING =
  'UNCLASSIFIED // FOR EXERCISE PURPOSES ONLY // ALL PERSONS, AGENCIES AND EVENTS ARE SIMULATED ' +
  '// DO NOT FORWARD OUTSIDE THE EXERCISE'

vi.mock('../chromeSettings/chromeSettingsService', async importOriginal => ({
  ...(await importOriginal<typeof import('../chromeSettings/chromeSettingsService')>()),
  getChromeSettings: vi.fn(async () => ({
    exerciseId: 'ex-test-staff-header-marking',
    chromeEnabled: true,
    watermarkEnabled: true,
    topText: LONG_MARKING,
    topFg: null,
    topBg: null,
    bottomText: null,
    bottomFg: null,
    bottomBg: null,
  })),
}))

let restore: (() => void) | null = null
afterEach(() => {
  restore?.()
  restore = null
})

function renderHeader(width: number) {
  restore = setViewport(width)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <StaffHeader surfaceName="Controller Console" />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe.each([
  ['desktop', 1440, STAFF_MARKING_MAX_WIDTH_PX],
  ['tablet', 1024, STAFF_MARKING_MAX_WIDTH_TABLET_PX],
])('the classification tag on a %s header (#940)', (_name, width, maxWidth) => {
  it('shows the exercise\'s banner text in full in the DOM, for screen readers', async () => {
    renderHeader(width)
    const tag = screen.getByTestId('staff-header-classification-tag')
    await waitFor(() => expect(tag).toHaveTextContent(LONG_MARKING))
  })

  it('cuts long text with an ellipsis on one line, at a set width', async () => {
    renderHeader(width)
    const tag = screen.getByTestId('staff-header-classification-tag')
    await waitFor(() => expect(tag).toHaveTextContent(LONG_MARKING))
    expect(tag).toHaveStyle({
      whiteSpace: 'nowrap',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      maxWidth: `${maxWidth}px`,
    })
  })

  it('puts the full text in the hover title, beside the training notice', async () => {
    renderHeader(width)
    const tag = screen.getByTestId('staff-header-classification-tag')
    await waitFor(() =>
      expect(tag).toHaveAttribute(
        'title',
        `${LONG_MARKING} — Training use only, all content simulated`,
      ),
    )
  })
})
