/**
 * features/planner/components/PersonasPanel.cast.test.tsx
 * Engine cast toggle (#971), the panel half, through the REAL panel, `usePersonaLifecycle`,
 * providers and mock adapters: the switch states itself in words, sends `{ castable }`, emits ONE
 * `steering_action` `persona_cast_toggle` on success and none on a refusal, shows (and announces)
 * the server's 409 verbatim, is disabled with a reason for an archived persona, and is hidden
 * when the backend sends no `castable`.
 */
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/core/services/api'
import { getEmittedTelemetryEvents, resetTelemetryBuffer } from '@/core/telemetry'
import { resetStubSession, setStubSession } from '@/core/auth/rolePermissions.testUtils'
import { renderInConsole } from '@/features/controller/personaEdit/PersonaCreateHarness.testUtils'
import { resetMockPersonaEdits, updateMockPersona } from '@/features/controller/personaEdit/personaEditMock'
import { setMockEnrolledPersonaIds } from '@/features/controller/personaEdit/personaLifecycleMock'
import { SEEDED_PERSONAS, type StaffPersona } from '@/features/personas'
import { PersonasPanel } from './PersonasPanel'

vi.mock('@/core/auth/session', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/auth/session')>()),
  useOptionalSession: (await import('@/core/auth/rolePermissions.testUtils')).stubbedSession,
}))

const TARGET = 'persona-tbrandt41'
const BASE = SEEDED_PERSONAS.find(p => p.id === TARGET) as StaffPersona

beforeEach(() => {
  resetStubSession()
  setStubSession({ role: 'planner', isLead: false })
  resetMockPersonaEdits()
  setMockEnrolledPersonaIds([])
  resetTelemetryBuffer()
})
afterEach(() => {
  vi.restoreAllMocks()
  resetMockPersonaEdits()
  setMockEnrolledPersonaIds([])
})

const steering = () =>
  getEmittedTelemetryEvents().filter(event => event.eventType === 'steering_action')

const castSwitch = async () => {
  const row = await screen.findByTestId(`persona-row-${TARGET}`)
  return within(row).getByRole('switch', { name: /include in ai cast/i })
}

describe('cast switch in the Personas panel', () => {
  it('turns on: sends { castable: true }, says "In AI cast", emits ONE persona_cast_toggle', async () => {
    updateMockPersona({ ...BASE, castable: false })
    const put = vi.spyOn(api, 'put')
    const user = userEvent.setup()
    await renderInConsole(<PersonasPanel />)
    const toggle = await castSwitch()
    expect(toggle).not.toBeChecked()
    expect(screen.getByTestId(`persona-cast-state-${TARGET}`)).toHaveTextContent('Not in AI cast')

    await user.click(toggle)
    await waitFor(() =>
      expect(screen.getByTestId(`persona-cast-state-${TARGET}`)).toHaveTextContent('In AI cast'),
    )
    expect(screen.getByTestId(`persona-cast-state-${TARGET}`)).not.toHaveTextContent('Not in')
    expect(put).toHaveBeenCalledTimes(1)
    expect(put.mock.calls[0]?.[0]).toBe(`/staff/personas/${TARGET}/castable`)
    expect(put.mock.calls[0]?.[1]).toEqual({ castable: true })
    expect(await castSwitch()).toBeChecked()

    const events = steering()
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      payload: { action: 'persona_cast_toggle', castable: true },
      target: { entityType: 'persona', entityId: TARGET },
    })
    expect(JSON.stringify(events[0])).not.toContain('Brandt')
  })

  it('turns off: sends { castable: false } and emits ONE event with castable false', async () => {
    updateMockPersona({ ...BASE, castable: true })
    const put = vi.spyOn(api, 'put')
    const user = userEvent.setup()
    await renderInConsole(<PersonasPanel />)
    const toggle = await castSwitch()
    expect(toggle).toBeChecked()
    await user.click(toggle)
    await waitFor(() =>
      expect(screen.getByTestId(`persona-cast-state-${TARGET}`)).toHaveTextContent('Not in AI cast'),
    )
    expect(put.mock.calls[0]?.[1]).toEqual({ castable: false })
    expect(steering()).toHaveLength(1)
    expect(steering()[0]).toMatchObject({ payload: { action: 'persona_cast_toggle', castable: false } })
  })

  it('shows and announces the 409 for a participant account, keeps the state, emits nothing', async () => {
    updateMockPersona({ ...BASE, castable: false })
    setMockEnrolledPersonaIds([TARGET])
    const user = userEvent.setup()
    await renderInConsole(<PersonasPanel />)
    await user.click(await castSwitch())
    const error = await screen.findByTestId(`persona-cast-error-${TARGET}`)
    expect(error).toHaveTextContent(
      'This persona is a participant\'s account, so the AI cannot also post as it.',
    )
    expect(screen.getByTestId(`persona-cast-alert-${TARGET}`)).toHaveAttribute('role', 'alert')
    expect(screen.getByTestId(`persona-cast-alert-${TARGET}`)).toContainElement(error)
    expect(await castSwitch()).not.toBeChecked()
    expect(screen.getByTestId(`persona-cast-state-${TARGET}`)).toHaveTextContent('Not in AI cast')
    expect(steering()).toHaveLength(0)
  })

  it('is disabled with a reason in words for an archived persona', async () => {
    updateMockPersona({ ...BASE, castable: false, archived: true })
    const user = userEvent.setup()
    await renderInConsole(<PersonasPanel />)
    await user.click(await screen.findByRole('checkbox', { name: /show archived/i }))
    const toggle = await castSwitch()
    expect(toggle).toBeDisabled()
    expect(screen.getByTestId(`persona-cast-reason-${TARGET}`)).toHaveTextContent(
      'Archived. Restore this persona to change its AI cast.',
    )
    expect(toggle).toHaveAccessibleDescription(/restore this persona/i)
  })

  it('is hidden when the persona has no castable (older backend)', async () => {
    await renderInConsole(<PersonasPanel />)
    await screen.findByTestId(`persona-row-${TARGET}`)
    expect(screen.queryByRole('switch', { name: /include in ai cast/i })).not.toBeInTheDocument()
  })
})
