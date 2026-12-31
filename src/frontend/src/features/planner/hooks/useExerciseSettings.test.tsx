/**
 * Saving a new time zone must reach the page's scope at once (#1118): every scenario time on a staff
 * page is shown and entered in the scope's zone.
 */
import type { ReactNode } from 'react'
import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, expect, it, vi } from 'vitest'
import type { ExerciseSettingsUpdate } from '../services/exerciseSettingsService'
import { useSaveExerciseSettings } from './useExerciseSettings'

const refresh = vi.hoisted(() => vi.fn())
const update = vi.hoisted(() => vi.fn())

vi.mock('@/core/exerciseContext', () => ({
  useOptionalExerciseContext: () => ({ timeZone: 'America/New_York' }),
  useOptionalExerciseScopeRefresh: () => refresh,
}))
vi.mock('../services/exerciseSettingsService', () => ({
  getExerciseSettings: vi.fn(),
  updateExerciseSettings: update,
}))

beforeEach(() => {
  refresh.mockReset().mockResolvedValue(undefined)
  update.mockReset()
})

async function save(timeZone: string): Promise<void> {
  update.mockResolvedValue({ timeZone })
  const client = new QueryClient()
  const { result } = renderHook(() => useSaveExerciseSettings(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  })
  act(() => result.current.mutate({ timeZone } as ExerciseSettingsUpdate))
  await waitFor(() => expect(result.current.isSuccess).toBe(true))
}

it('refreshes the page scope when the saved time zone is a different one', async () => {
  await save('America/Los_Angeles')
  expect(refresh).toHaveBeenCalledTimes(1)
})

it('leaves the page scope alone when the time zone did not change', async () => {
  await save('America/New_York')
  expect(refresh).not.toHaveBeenCalled()
})
