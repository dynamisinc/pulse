/**
 * features/planner/components/PersonasPanel.test.tsx
 * ---------------------------------------------------------------------------
 * Persona create (#55): Exercise Settings -> Personas. The REAL panel, hooks, providers and mock
 * adapter. Lists the exercise's personas (words, not colour), filters, "New persona" creates one
 * that shows up in the list and is announced, a per-row Edit opens the SAME edit dialog (handle
 * editable only for a staff-created persona), and the write controls hide for an evaluator.
 */
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetStubSession, setStubSession } from '@/core/auth/rolePermissions.testUtils'
import { renderInConsole } from '@/features/controller/personaEdit/PersonaCreateHarness.testUtils'
import { resetMockPersonaEdits } from '@/features/controller/personaEdit/personaEditMock'
import { SEEDED_PERSONAS } from '@/features/personas'
import { PersonasPanel } from './PersonasPanel'

vi.mock('@/core/auth/session', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/auth/session')>()),
  useOptionalSession: (await import('@/core/auth/rolePermissions.testUtils')).stubbedSession,
}))

beforeEach(() => {
  resetStubSession()
  setStubSession({ role: 'planner', isLead: false })
  resetMockPersonaEdits()
})
afterEach(() => resetMockPersonaEdits())

describe('PersonasPanel', () => {
  it('lists every persona of the exercise with words for verified and origin, under an h2', async () => {
    await renderInConsole(<PersonasPanel />)
    expect(screen.getByRole('heading', { level: 2, name: 'Personas' })).toBeInTheDocument()
    const water = await screen.findByTestId('persona-row-persona-fairhavenwater')
    expect(within(water).getByText('@FairhavenWater')).toBeInTheDocument()
    expect(within(water).getByText('Verified')).toBeInTheDocument()
    expect(within(water).getByText('Built in')).toBeInTheDocument()
    expect(screen.getAllByRole('row').length).toBeGreaterThan(SEEDED_PERSONAS.length)
  })

  it('filters by name, handle or type', async () => {
    const user = userEvent.setup()
    await renderInConsole(<PersonasPanel />)
    await screen.findByTestId('persona-row-persona-fairhavenwater')
    await user.type(screen.getByLabelText('Filter personas'), 'fairhavenwater')
    expect(screen.getByTestId('persona-row-persona-fairhavenwater')).toBeInTheDocument()
    expect(screen.queryByTestId('persona-row-persona-tbrandt41')).not.toBeInTheDocument()
    await user.clear(screen.getByLabelText('Filter personas'))
    await user.type(screen.getByLabelText('Filter personas'), 'zzzz-nothing')
    expect(screen.getByTestId('personas-empty')).toHaveTextContent('No personas match this filter.')
  })

  it('New persona creates one: it appears in the list marked "Created by staff" and is announced', async () => {
    const user = userEvent.setup()
    await renderInConsole(<PersonasPanel />)
    await screen.findByTestId('persona-row-persona-fairhavenwater')
    await user.click(screen.getByTestId('persona-create-button'))
    await screen.findByRole('dialog', { name: 'New persona' })
    await user.type(screen.getByLabelText(/display name/i), 'Kestrel Water Authority')
    await user.type(screen.getByLabelText(/^handle/i), 'KestrelWater')
    await user.selectOptions(screen.getByLabelText(/persona type/i), 'agency')
    await user.click(screen.getByRole('button', { name: 'Create persona' }))

    const row = await screen.findByTestId('persona-row-persona-kestrelwater')
    expect(within(row).getByText('Created by staff')).toBeInTheDocument()
    expect(within(row).getByText('Agency')).toBeInTheDocument()
    expect(screen.getByTestId('personas-status')).toHaveTextContent(
      'Created Kestrel Water Authority (@KestrelWater).',
    )
  })

  it('Edit opens the edit dialog: handle read-only for a seeded persona, editable for a staff-created one', async () => {
    const user = userEvent.setup()
    await renderInConsole(<PersonasPanel />)
    await user.click(await screen.findByTestId('persona-row-edit-persona-fairhavenwater'))
    await screen.findByRole('dialog', { name: 'Edit persona' })
    expect(screen.getByTestId('persona-edit-handle')).toHaveAttribute('readonly')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() =>
      expect(screen.getByTestId('persona-row-edit-persona-fairhavenwater')).toHaveFocus())

    await user.click(screen.getByTestId('persona-create-button'))
    await user.type(screen.getByLabelText(/display name/i), 'Heron')
    await user.type(screen.getByLabelText(/^handle/i), 'Heron')
    await user.selectOptions(screen.getByLabelText(/persona type/i), 'citizen')
    await user.click(screen.getByRole('button', { name: 'Create persona' }))
    await user.click(await screen.findByTestId('persona-row-edit-persona-heron'))
    await screen.findByRole('dialog', { name: 'Edit persona' })
    expect(screen.getByTestId('persona-edit-handle')).not.toHaveAttribute('readonly')
  })

  it('hides New persona and Edit for an evaluator but still lists the personas', async () => {
    setStubSession({ role: 'evaluator' })
    await renderInConsole(<PersonasPanel />)
    await screen.findByTestId('persona-row-persona-fairhavenwater')
    expect(screen.queryByTestId('persona-create-button')).not.toBeInTheDocument()
    expect(screen.queryByTestId('persona-row-edit-persona-fairhavenwater')).not.toBeInTheDocument()
  })
})
