/**
 * features/controller/ControllerConsoleRoute.personaCreate.test.tsx
 * ---------------------------------------------------------------------------
 * Persona create (#55; persona-operation story 05) through the REAL console route: the Ctrl+K
 * persona search carries a keyboard-reachable "New persona"; creating one there closes the
 * palette, makes the new persona the ACTIVE one and opens the persona dock to post as it
 * immediately; ONE `persona_create` steering event is emitted.
 */
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ExerciseContextProvider } from '@/core/exerciseContext'
import { resetExerciseClock, setExerciseClock } from '@/core/clock'
import { getEmittedTelemetryEvents, resetTelemetryBuffer } from '@/core/telemetry'
import { postStore } from '@/features/social/services/postStore'
import { removedPosts } from '@/features/social/services/removedPosts'
import { reviewStore } from './engine/services/reviewStore'
import { engineControlStore } from './engine/hooks/useEngineControl'
import { engineSettingsStore } from './engine/hooks/useEngineSettings'
import { composeAsPersonaDraftStore } from './hooks/useComposeAsPersona'
import { ControllerConsoleRoute } from './ControllerConsoleRoute'
import { resetMockPersonaEdits } from './personaEdit/personaEditMock'
import { injectMock } from './runSheet/injectMock'

vi.mock('@/features/controller/access/useCanControl', () => ({
  useCanControl: () => true,
  useCanEditContent: () => true,
  useCanStaffPost: () => true,
  useCanStaffPin: () => true,
}))

vi.setConfig({ testTimeout: 60_000 })

beforeEach(() => {
  injectMock.reset()
  setExerciseClock({ scenarioNow: () => new Date('2033-09-04T14:00:30Z') })
  postStore.resetForTests({ withDemoFixtures: true })
  reviewStore.resetForTests()
  engineControlStore.resetForTests()
  engineSettingsStore.resetForTests()
  composeAsPersonaDraftStore.resetForTests()
  resetTelemetryBuffer()
  removedPosts.resetForTests()
  resetMockPersonaEdits()
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: 1440 >= Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? Infinity),
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }))
})

afterEach(() => {
  resetExerciseClock()
  injectMock.dispose()
  postStore.resetForTests()
  engineSettingsStore.resetForTests()
  composeAsPersonaDraftStore.resetForTests()
  removedPosts.resetForTests()
  resetMockPersonaEdits()
  vi.unstubAllGlobals()
})

describe('"New persona" in the Ctrl+K persona search', () => {
  it('is one Tab from the search, creates the persona, opens the dock as it, and emits once', async () => {
    const user = userEvent.setup({ delay: null })
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <ExerciseContextProvider>
          <MemoryRouter initialEntries={['/console']}>
            <ControllerConsoleRoute />
          </MemoryRouter>
        </ExerciseContextProvider>
      </QueryClientProvider>,
    )
    await screen.findByRole('region', { name: 'Live world' })

    await user.keyboard('{Control>}k{/Control}')
    const palette = await screen.findByTestId('command-palette')
    const newPersona = await within(palette).findByTestId('persona-create-button')
    expect(newPersona).toHaveTextContent('New persona')

    // Keyboard-reachable: from the one search field, Shift+Tab lands on it and Enter opens it.
    await user.tab({ shift: true })
    expect(newPersona).toHaveFocus()
    await user.keyboard('{Enter}')
    await screen.findByRole('dialog', { name: 'New persona' })
    await user.type(screen.getByLabelText(/display name/i), 'Kestrel Water Authority')
    await user.type(screen.getByLabelText(/^handle/i), 'KestrelWater')
    await user.selectOptions(screen.getByLabelText(/persona type/i), 'agency')
    await user.click(screen.getByRole('button', { name: 'Create persona' }))

    await waitFor(() => expect(screen.queryByTestId('command-palette')).toBeNull())
    const dock = await screen.findByTestId('persona-dock-host')
    expect(within(dock).getAllByText(/Kestrel Water Authority/).length).toBeGreaterThan(0)

    const events = getEmittedTelemetryEvents().filter(
      event => event.eventType === 'steering_action',
    )
    expect(events.filter(event => (event.payload as { action?: string }).action === 'persona_create'))
      .toHaveLength(1)
  })
})
