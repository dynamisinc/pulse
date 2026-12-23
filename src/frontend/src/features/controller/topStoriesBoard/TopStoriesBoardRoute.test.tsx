/**
 * The board route across an in-place exercise switch (exercise-portal story 22; COR-001): nothing
 * said or pending under one exercise is shown under the next. The staff shell chrome is stubbed.
 */
import type { ReactNode } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import { ThemeProvider } from '@mui/material/styles'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { cobraTheme } from '@/theme/cobraTheme'
import { ExerciseContextProvider, useExerciseScopeRefresh } from '@/core/exerciseContext'
import {
  resolveExerciseContext,
  type ExerciseScope,
} from '@/core/exerciseContext/exerciseContextResolver'
import { resetContentMock } from '../content/contentMock'
import { makeQueryClient } from '../runSheet/runSheetTestHarness'
import { clearPublishedNews, publishStory } from './boardTestKit'
import { TopStoriesBoardRoute } from './TopStoriesBoardRoute'

vi.mock('../access', () => ({ useCanControl: () => true }))
vi.mock('@/features/staffShell/StaffShellFrame', () => ({
  StaffShellFrame: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}))
vi.mock('@/features/staffShell/components/StaffHeader', () => ({ StaffHeader: () => null }))
vi.mock('@/features/staffShell/components/Toolstrip', () => ({ Toolstrip: () => null }))
vi.mock('@/core/exerciseContext/exerciseContextResolver', async importOriginal => {
  const actual =
    await importOriginal<typeof import('@/core/exerciseContext/exerciseContextResolver')>()
  return { ...actual, resolveExerciseContext: vi.fn() }
})

const EX_A: ExerciseScope = {
  exerciseId: 'ex-a-0001',
  exerciseName: 'Exercise A',
  timeZone: 'UTC',
  status: 'live',
}
const EX_B: ExerciseScope = { ...EX_A, exerciseId: 'ex-b-0002', exerciseName: 'Exercise B' }

function Switcher() {
  const refresh = useExerciseScopeRefresh()
  return <button type="button" onClick={() => void refresh()}>Switch exercise</button>
}

beforeEach(async () => {
  resetContentMock()
  await clearPublishedNews()
  await publishStory('Charlie story')
  vi.mocked(resolveExerciseContext).mockReset()
})

describe('TopStoriesBoardRoute across an exercise switch', () => {
  it('starts clean in the next exercise', async () => {
    const user = userEvent.setup()
    vi.mocked(resolveExerciseContext).mockResolvedValueOnce(EX_A).mockResolvedValue(EX_B)
    render(
      <ThemeProvider theme={cobraTheme}>
        <QueryClientProvider client={makeQueryClient()}>
          <ExerciseContextProvider>
            <Switcher />
            <TopStoriesBoardRoute />
          </ExerciseContextProvider>
        </QueryClientProvider>
      </ThemeProvider>,
    )
    await user.click(await screen.findByRole('button', { name: 'Pin: Charlie story' }))
    await waitFor(() =>
      expect(screen.getByTestId('board-notice')).toHaveTextContent('Pinned "Charlie story"'))

    await user.click(screen.getByRole('button', { name: 'Switch exercise' }))
    await waitFor(() => expect(screen.getByTestId('board-notice')).toBeEmptyDOMElement())
  }, 30_000)
})
