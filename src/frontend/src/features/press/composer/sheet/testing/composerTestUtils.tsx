/**
 * features/press/composer/sheet/testing/composerTestUtils.tsx
 * ---------------------------------------------------------------------------
 * TEST-ONLY harness for the letterhead sheet (press-room story 07). The REAL composer, hooks,
 * guards and press mock adapter run; only the exercise context is mocked by each test file
 * (`vi.mock('@/core/exerciseContext', ...)`). The scenario clock is pinned. Never import from
 * app code.
 */

import { type ReactNode } from 'react'
import { render } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, vi } from 'vitest'
import { pinScenarioClock, resetExerciseClock } from '@/features/channels/primitives/primitivesTestUtils'
import { resetPressMockScenario } from '../../../mocks'
import { installProseMirrorPolyfills } from './proseMirrorPolyfills'

/** The pinned scenario instant: 11:05 AM in America/New_York. */
export const PINNED_ISO = '2026-12-02T16:05:00Z'

/** Pins the scenario clock (Date faked, timers real) and resets the press mock around each test. */
export function installComposerHarness(): void {
  installProseMirrorPolyfills()
  beforeEach(() => {
    pinScenarioClock(PINNED_ISO)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.parse('2031-01-01T00:00:00Z'))
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    resetExerciseClock()
    resetPressMockScenario()
  })
}

export function renderWithProviders(ui: ReactNode, path = '/press/compose') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const result = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter>
    </QueryClientProvider>,
  )
  return { ...result, client }
}
