/**
 * features/controller/personaEdit/PersonaEditDialog.cast.test.tsx
 * Engine cast toggle (#971), the edit-dialog half: the switch sits in the dialog, flips
 * immediately (its own request, not part of Save), emits ONE `persona_cast_toggle`, shows a
 * refusal in words, and is hidden when the persona carries no `castable`.
 */
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getEmittedTelemetryEvents, resetTelemetryBuffer } from '@/core/telemetry'
import { SEEDED_PERSONAS, type StaffPersona } from '@/features/personas'
import { renderPersonaEdit } from './PersonaEditHarness.testUtils'
import { resetMockPersonaEdits, updateMockPersona } from './personaEditMock'
import { setMockEnrolledPersonaIds } from './personaLifecycleMock'

const BASE = SEEDED_PERSONAS.find(p => p.id === 'persona-tbrandt41') as StaffPersona

beforeEach(() => {
  resetMockPersonaEdits()
  setMockEnrolledPersonaIds([])
  resetTelemetryBuffer()
})
afterEach(() => {
  resetMockPersonaEdits()
  setMockEnrolledPersonaIds([])
})

async function open(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByTestId('persona-edit-button'))
  await screen.findByRole('dialog', { name: 'Edit persona' })
}
const steering = () =>
  getEmittedTelemetryEvents().filter(event => event.eventType === 'steering_action')

describe('PersonaEditDialog cast switch', () => {
  it('flips on at once and emits ONE persona_cast_toggle', async () => {
    const persona = { ...BASE, castable: false }
    updateMockPersona(persona)
    const user = userEvent.setup()
    await renderPersonaEdit(persona)
    await open(user)
    const toggle = screen.getByRole('switch', { name: /include in ai cast/i })
    expect(toggle).not.toBeChecked()
    await user.click(toggle)
    await waitFor(() => expect(screen.getByRole('switch', { name: /include in ai cast/i })).toBeChecked())
    expect(screen.getByTestId(`persona-cast-state-${BASE.id}`)).toHaveTextContent('In AI cast')
    expect(steering()).toHaveLength(1)
    expect(steering()[0]).toMatchObject({ payload: { action: 'persona_cast_toggle', castable: true } })
  })

  it('shows the refusal in words for a participant account', async () => {
    const persona = { ...BASE, castable: false }
    updateMockPersona(persona)
    setMockEnrolledPersonaIds([BASE.id])
    const user = userEvent.setup()
    await renderPersonaEdit(persona)
    await open(user)
    await user.click(screen.getByRole('switch', { name: /include in ai cast/i }))
    expect(await screen.findByTestId(`persona-cast-error-${BASE.id}`)).toHaveTextContent(
      'This persona is a participant\'s account, so the AI cannot also post as it.',
    )
    expect(steering()).toHaveLength(0)
  })

  it('is not offered for a participant\'s account; words say why (#1102)', async () => {
    const user = userEvent.setup()
    await renderPersonaEdit({ ...BASE, castable: false, heldByParticipant: true })
    await open(user)
    expect(screen.queryByRole('switch', { name: /include in ai cast/i })).not.toBeInTheDocument()
    expect(screen.getByTestId('persona-edit-cast')).toHaveTextContent(
      'A participant\'s account. The AI cannot post as it.',
    )
  })

  it('can still be turned OFF for a participant\'s account', async () => {
    const user = userEvent.setup()
    await renderPersonaEdit({ ...BASE, castable: true, heldByParticipant: true })
    await open(user)
    expect(screen.getByRole('switch', { name: /include in ai cast/i })).toBeEnabled()
  })

  it('is hidden when the persona has no castable', async () => {
    const user = userEvent.setup()
    await renderPersonaEdit(BASE)
    await open(user)
    expect(screen.queryByRole('switch', { name: /include in ai cast/i })).not.toBeInTheDocument()
  })
})
