/**
 * #1102 through the REAL console route: a participant is given the persona a controller is already
 * operating as. Once the persona list is read again, the composer asks for the tick.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ExerciseContextProvider } from '@/core/exerciseContext'
import { resetExerciseClock, setExerciseClock } from '@/core/clock'
import { resetTelemetryBuffer } from '@/core/telemetry'
import { invalidatePersonas } from '@/features/personas/personaService'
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

const holder = vi.hoisted(() => ({ handle: '' }))
vi.mock('@/features/personas', async importOriginal => {
  const real = await importOriginal<typeof import('@/features/personas')>()
  const { useMemo } = await import('react')
  return {
    ...real,
    useStaffPersonas: (includeArchived?: boolean) => {
      const result = real.useStaffPersonas(includeArchived)
      return useMemo(() => ({
        ...result,
        personas: result.personas.map(persona =>
          persona.handle === holder.handle ? { ...persona, heldByParticipant: true } : persona),
      }), [result])
    },
  }
})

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
  holder.handle = ''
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

describe('a persona given to a participant while a controller operates as it', () => {
  it('asks for the tick once the list is read again', async () => {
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
    await user.click(newPersona)
    await screen.findByRole('dialog', { name: 'New persona' })
    await user.type(screen.getByLabelText(/display name/i), 'Kestrel Water Authority')
    await user.type(screen.getByLabelText(/^handle/i), 'KestrelWater')
    await user.selectOptions(screen.getByLabelText(/persona type/i), 'agency')
    await user.click(screen.getByRole('button', { name: 'Create persona' }))

    await waitFor(() => expect(screen.queryByTestId('command-palette')).toBeNull())
    const dock = await screen.findByTestId('persona-dock-host')
    expect(within(dock).queryByTestId('participant-account-confirm')).toBeNull()

    holder.handle = 'KestrelWater'
    act(() => invalidatePersonas())

    expect(await within(dock).findByTestId('participant-account-confirm')).toHaveTextContent(
      'Post as Kestrel Water Authority',
    )
  })
})
