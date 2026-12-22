/**
 * features/planner/components/PersonasPanel.history.test.tsx
 * Persona backdated history (story 04, #56), the entry points: each Personas panel row has a
 * History button that opens the History dialog for THAT persona, and the persona edit dialog has
 * the same action. Read-only sessions (no content authoring) get no button.
 */
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetStubSession, setStubSession } from '@/core/auth/rolePermissions.testUtils'
import { resetMockExerciseStatus, setMockExerciseStatus } from '@/core/exerciseContext/exerciseContextResolver'
import { renderInConsole } from '@/features/controller/personaEdit/PersonaCreateHarness.testUtils'
import { resetMockPersonaEdits } from '@/features/controller/personaEdit/personaEditMock'
import { resetMockPersonaHistory } from '@/features/controller/services/personaHistoryMock'
import { PersonasPanel } from './PersonasPanel'

vi.mock('@/core/auth/session', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/auth/session')>()),
  useOptionalSession: (await import('@/core/auth/rolePermissions.testUtils')).stubbedSession,
}))

const TARGET = 'persona-tbrandt41'

beforeEach(() => {
  resetStubSession()
  setStubSession({ role: 'planner', isLead: false })
  setMockExerciseStatus('build')
  resetMockPersonaEdits()
  resetMockPersonaHistory()
})
afterEach(() => {
  resetMockExerciseStatus()
  resetMockPersonaEdits()
  resetMockPersonaHistory()
})

describe('History entry points', () => {
  it('a row\'s History button opens the dialog for that persona, and Close returns', async () => {
    const user = userEvent.setup()
    await renderInConsole(<PersonasPanel />)
    const row = await screen.findByTestId(`persona-row-${TARGET}`)
    await user.click(within(row).getByTestId(`persona-row-history-${TARGET}`))
    const dialog = await screen.findByTestId('persona-history-dialog')
    expect(dialog).toHaveTextContent(/History: .*@tbrandt41/)
    await user.click(within(dialog).getByTestId('history-close'))
    await waitFor(() => expect(screen.queryByTestId('persona-history-dialog')).toBeNull())
  })

  it('the persona edit dialog has a History action too', async () => {
    const user = userEvent.setup()
    await renderInConsole(<PersonasPanel />)
    const row = await screen.findByTestId(`persona-row-${TARGET}`)
    await user.click(within(row).getByTestId(`persona-row-edit-${TARGET}`))
    const section = await screen.findByTestId('persona-edit-history')
    await user.click(within(section).getByRole('button', { name: /^History for / }))
    expect(await screen.findByTestId('persona-history-dialog')).toBeInTheDocument()
  })

  it('an evaluator session gets no History button', async () => {
    setStubSession({ role: 'evaluator', isLead: false })
    await renderInConsole(<PersonasPanel />)
    await screen.findByTestId(`persona-row-${TARGET}`)
    expect(screen.queryByTestId(`persona-row-history-${TARGET}`)).toBeNull()
  })
})
