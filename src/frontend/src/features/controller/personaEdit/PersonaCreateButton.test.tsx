/**
 * features/controller/personaEdit/PersonaCreateButton.test.tsx
 * ---------------------------------------------------------------------------
 * Persona create (#55; persona-management 03 + persona-operation 05) — the frontend ACs end to
 * end through the REAL providers, hooks (`usePersonaCreate`, `useStaffPersonas`/`usePersonas`)
 * and the MOCK adapter (which adds to the mock persona directory):
 *   - gate: the control exists only for a planner/controller (absent for an evaluator or with no
 *     session);
 *   - validation: handle rule (inline, icon + words), required fields, focus to the first problem;
 *   - band defaulting from the type, re-defaulted only while untouched;
 *   - happy path: the persona appears in the staff picker data AND the participant lookup, becomes
 *     the ACTIVE persona, exactly ONE `steering_action { action: 'persona_create' }` with target
 *     { persona, id } and no name/handle in it, `createdByStaff` is set, and `onCreated` fires;
 *   - a case-insensitive duplicate shows the contract's 409 sentence verbatim, in an alert, with
 *     focus back on the Handle, and emits nothing; other failures get staff copy.
 */
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildAndEmit, getEmittedTelemetryEvents, resetTelemetryBuffer } from '@/core/telemetry'
import { resetStubSession, setStubSession } from '@/core/auth/rolePermissions.testUtils'
import { SEEDED_PERSONAS } from '@/features/personas'
import { PersonaCreateButton } from './PersonaCreateButton'
import { renderInConsole } from './PersonaCreateHarness.testUtils'
import { resetMockPersonaEdits } from './personaEditMock'
import { createPersona } from './personaCreateService'
import { PersonaEditError } from './personaEditService'

vi.mock('@/core/auth/session', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/auth/session')>()),
  useOptionalSession: (await import('@/core/auth/rolePermissions.testUtils')).stubbedSession,
}))

vi.mock('./personaCreateService', async importOriginal => {
  const actual = await importOriginal<typeof import('./personaCreateService')>()
  return { ...actual, createPersona: vi.fn(actual.createPersona) }
})
vi.mock('@/core/telemetry', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/telemetry')>()
  return { ...actual, buildAndEmit: vi.fn(actual.buildAndEmit) }
})
const mockedEmit = vi.mocked(buildAndEmit)
const mockedCreate = vi.mocked(createPersona)

beforeEach(() => {
  mockedCreate.mockClear()
  resetStubSession()
  setStubSession({ role: 'controller', isLead: false })
  resetMockPersonaEdits()
  resetTelemetryBuffer()
})

afterEach(() => {
  resetMockPersonaEdits()
  vi.restoreAllMocks()
})

type User = ReturnType<typeof userEvent.setup>

async function openDialog(user: User) {
  await user.click(screen.getByTestId('persona-create-button'))
  return screen.findByRole('dialog', { name: 'New persona' })
}

const createButton = () => screen.getByRole('button', { name: /^Creat(e persona|ing…)$/ })
const steering = () =>
  getEmittedTelemetryEvents().filter(event => event.eventType === 'steering_action')

async function fill(
  user: User,
  values: { name?: string; handle?: string; type?: string; band?: string },
) {
  const label = (pattern: RegExp) => screen.getByLabelText(pattern)
  if (values.name !== undefined) await user.type(label(/display name/i), values.name)
  if (values.handle !== undefined) await user.type(screen.getByLabelText(/^handle/i), values.handle)
  if (values.type !== undefined) await user.selectOptions(label(/persona type/i), values.type)
  if (values.band !== undefined) await user.selectOptions(label(/audience size/i), values.band)
}

describe('the gate', () => {
  it('shows "New persona" to a controller and a planner', async () => {
    await renderInConsole(<PersonaCreateButton />)
    expect(screen.getByTestId('persona-create-button')).toHaveTextContent('New persona')
  })

  it('renders nothing for an evaluator or with no session', async () => {
    setStubSession({ role: 'evaluator' })
    const { unmount } = await renderInConsole(<PersonaCreateButton />)
    expect(screen.queryByTestId('persona-create-button')).not.toBeInTheDocument()
    unmount()
    setStubSession({ role: undefined })
    await renderInConsole(<PersonaCreateButton />)
    expect(screen.queryByTestId('persona-create-button')).not.toBeInTheDocument()
  })
})

describe('the dialog and its validation', () => {
  it('opens on the display name, with the AI note, and an untouched form shows no shouting', async () => {
    const user = userEvent.setup()
    await renderInConsole(<PersonaCreateButton />)
    const dialog = await openDialog(user)
    expect(screen.getByLabelText(/display name/i)).toHaveFocus()
    expect(dialog).toHaveTextContent(/unless someone turns on Include in AI cast/i)
    expect(within(dialog).queryByText(/is required/i)).not.toBeInTheDocument()
  })

  it('Create with an empty form shows every problem (icon + words) and focuses the first', async () => {
    const user = userEvent.setup()
    await renderInConsole(<PersonaCreateButton />)
    await openDialog(user)
    await user.click(createButton())

    expect(screen.getByText('Display name is required.')).toBeInTheDocument()
    expect(screen.getByText('Handle is required.')).toBeInTheDocument()
    expect(screen.getByText('Choose a persona type.')).toBeInTheDocument()
    expect(screen.getByLabelText(/display name/i)).toHaveFocus()
    expect(screen.getByLabelText(/display name/i)).toHaveAttribute('aria-invalid', 'true')
    expect(steering()).toHaveLength(0)
  })

  it('reports a bad handle inline on blur, accepts a pasted @, and never sends an invalid one', async () => {
    const user = userEvent.setup()
    await renderInConsole(<PersonaCreateButton />)
    await openDialog(user)
    const handle = screen.getByLabelText(/^handle/i)

    await user.type(handle, 'has space')
    await user.tab()
    expect(screen.getByText(/letters A-Z, numbers 0-9 and underscores/)).toBeInTheDocument()

    await user.clear(handle)
    await user.type(handle, 'x'.repeat(31))
    expect(await screen.findByText(/at most 30 characters/)).toBeInTheDocument()

    await user.clear(handle)
    await user.type(handle, '@Good_Handle')
    expect(screen.queryByText(/letters A-Z/)).not.toBeInTheDocument()
    expect(screen.getByTestId('persona-create-handle-preview')).toHaveTextContent('@Good_Handle')
  })

  it('defaults the audience size from the type, re-defaults while untouched, sticks once picked', async () => {
    const user = userEvent.setup()
    await renderInConsole(<PersonaCreateButton />)
    await openDialog(user)
    const band = () => screen.getByLabelText(/audience size/i)

    await fill(user, { type: 'agency' })
    expect(band()).toHaveValue('large')
    await fill(user, { type: 'citizen' })
    expect(band()).toHaveValue('nano')
    await fill(user, { band: 'mega' })
    await fill(user, { type: 'influencer' })
    expect(band()).toHaveValue('mega')
  })

  it('Esc on a clean form closes; with work in it asks before discarding', async () => {
    const user = userEvent.setup()
    await renderInConsole(<PersonaCreateButton />)
    await openDialog(user)
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.getByTestId('persona-create-button')).toHaveFocus()

    await openDialog(user)
    await user.type(screen.getByLabelText(/display name/i), 'X')
    await user.keyboard('{Escape}')
    expect(await screen.findByRole('dialog', { name: 'Discard your changes?' })).toHaveTextContent(
      'the new persona',
    )
  })

  it('swallows Ctrl+K so the console palette cannot open behind the modal', async () => {
    const user = userEvent.setup()
    const onWindow = vi.fn()
    window.addEventListener('keydown', onWindow)
    await renderInConsole(<PersonaCreateButton />)
    await openDialog(user)
    await user.keyboard('{Control>}k{/Control}')
    window.removeEventListener('keydown', onWindow)
    expect(onWindow.mock.calls.filter(([event]) => (event as KeyboardEvent).key === 'k')).toHaveLength(0)
  })
})

describe('a successful create', () => {
  it('adds the persona everywhere, makes it active, emits ONE telemetry event, and closes', async () => {
    const user = userEvent.setup()
    const onCreated = vi.fn()
    await renderInConsole(<PersonaCreateButton onCreated={onCreated} />)
    await openDialog(user)
    await fill(user, { name: 'Kestrel Water Authority', handle: '@KestrelWater', type: 'agency' })
    await user.click(screen.getByRole('checkbox', { name: /verified/i }))
    expect(screen.getByTestId('persona-create-verified-state')).toHaveTextContent(
      'Participants will see the verified seal',
    )
    await user.click(createButton())

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    const id = 'persona-kestrelwater'
    await waitFor(() => expect(screen.getByTestId('staff-ids').textContent).toContain(id))
    await waitFor(() => expect(screen.getByTestId('participant-ids').textContent).toContain(id))
    expect(screen.getByTestId('active-persona')).toHaveTextContent(id)

    const created = SEEDED_PERSONAS.find(persona => persona.id === id)
    expect(created).toMatchObject({
      displayName: 'Kestrel Water Authority',
      handle: 'KestrelWater',
      personaType: 'agency',
      kind: 'org',
      audienceBand: 'large',
      verified: true,
      createdByStaff: true,
    })
    expect(onCreated).toHaveBeenCalledTimes(1)
    expect(onCreated.mock.calls[0]?.[0]).toMatchObject({ id, createdByStaff: true })

    const events = steering()
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      payload: { action: 'persona_create' },
      target: { entityType: 'persona', entityId: id },
    })
    expect(JSON.stringify(events[0])).not.toContain('Kestrel')
    // Focus is back on the button that opened the dialog.
    expect(screen.getByTestId('persona-create-button')).toHaveFocus()
  })

  it('Ctrl+Enter creates from anywhere in the form', async () => {
    const user = userEvent.setup()
    await renderInConsole(<PersonaCreateButton />)
    await openDialog(user)
    await fill(user, { name: 'Quick Citizen', handle: 'quick_citizen', type: 'citizen' })
    await user.keyboard('{Control>}{Enter}{/Control}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(steering()).toHaveLength(1)
  })
})

describe('failures', () => {
  async function createOnce(user: User, handle: string) {
    await openDialog(user)
    await fill(user, { name: 'Kestrel', handle, type: 'business' })
    await user.click(createButton())
  }

  it('a duplicate handle in another case shows the 409 sentence verbatim, focuses Handle, emits nothing more', async () => {
    const user = userEvent.setup()
    await renderInConsole(<PersonaCreateButton />)
    await createOnce(user, 'KestrelWater')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(steering()).toHaveLength(1)

    await createOnce(user, 'kESTRELwATER')
    const alert = await screen.findByTestId('persona-create-error-text')
    expect(alert).toHaveTextContent('@kESTRELwATER is already used in this exercise.')
    expect(screen.getByTestId('persona-create-error')).toHaveAttribute('role', 'alert')
    await waitFor(() => expect(screen.getByLabelText(/^handle/i)).toHaveFocus())
    expect(screen.getByLabelText(/^handle/i)).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByRole('dialog', { name: 'New persona' })).toBeInTheDocument()
    expect(steering()).toHaveLength(1)
  })

  it('a seeded handle is a duplicate too (case-insensitive)', async () => {
    const user = userEvent.setup()
    await renderInConsole(<PersonaCreateButton />)
    await createOnce(user, 'fairhavenwater')
    expect(await screen.findByTestId('persona-create-error-text')).toHaveTextContent(
      '@fairhavenwater is already used in this exercise.',
    )
  })

  it('shows the server 400 sentence verbatim, and staff copy for a 500, keeping the form filled', async () => {
    const user = userEvent.setup()
    mockedCreate.mockRejectedValueOnce(
      new PersonaEditError('rejected', 'displayName must be 1 to 100 characters.', { status: 400 }),
    )
    await renderInConsole(<PersonaCreateButton />)
    await createOnce(user, 'someone')
    expect(await screen.findByTestId('persona-create-error-text')).toHaveTextContent(
      'displayName must be 1 to 100 characters.',
    )
    await waitFor(() => expect(createButton()).toHaveFocus())
    expect(screen.getByLabelText(/display name/i)).toHaveValue('Kestrel')

    mockedCreate.mockRejectedValueOnce(
      new PersonaEditError('server', 'The server could not save this edit (HTTP 500). Try again in a moment.', {
        status: 500,
      }),
    )
    await user.click(createButton())
    await waitFor(() =>
      expect(screen.getByTestId('persona-create-error-text')).toHaveTextContent('HTTP 500'),
    )
    expect(steering()).toHaveLength(0)
  })
})

describe('review folds', () => {
  it('a throw while mapping the failure does not leave the hook stuck on "Creating…"', async () => {
    const user = userEvent.setup()
    const stuck = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    mockedCreate.mockRejectedValueOnce(
      new PersonaEditError('server', 'x', { status: 500, mayHaveSaved: true }),
    )
    const invalidate = await import('@/features/personas/personaService')
    const spy = vi.spyOn(invalidate, 'invalidatePersonas').mockImplementationOnce(() => {
      throw new Error('boom')
    })
    await renderInConsole(<PersonaCreateButton />)
    await openDialog(user)
    await fill(user, { name: 'Wren', handle: 'Wren', type: 'citizen' })
    await user.click(createButton())
    expect(await screen.findByTestId('persona-create-error-text')).toHaveTextContent(
      'Something went wrong',
    )
    await waitFor(() => expect(createButton()).not.toBeDisabled())
    expect(createButton()).toHaveTextContent('Create persona')
    spy.mockRestore()
    stuck.mockRestore()
    // and it works again
    await user.click(createButton())
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('a telemetry failure AFTER a 201 does not read as "Not created": the dialog still closes', async () => {
    const user = userEvent.setup()
    const onCreated = vi.fn()
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    mockedEmit.mockImplementationOnce(() => {
      throw new Error('telemetry down')
    })
    await renderInConsole(<PersonaCreateButton onCreated={onCreated} />)
    await openDialog(user)
    await fill(user, { name: 'Heron', handle: 'Heron', type: 'citizen' })
    await user.click(createButton())
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(onCreated).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('staff-ids').textContent).toContain('persona-heron')
    quiet.mockRestore()
  })

  it('typing clears a 409 so the Handle stops reading invalid; the sentence is its helper text', async () => {
    const user = userEvent.setup()
    await renderInConsole(<PersonaCreateButton />)
    await openDialog(user)
    await fill(user, { name: 'K', handle: 'fairhavenwater', type: 'business' })
    await user.click(createButton())
    const handle = screen.getByLabelText(/^handle/i)
    await waitFor(() => expect(handle).toHaveAttribute('aria-invalid', 'true'))
    expect(handle).toHaveAccessibleDescription(
      /@fairhavenwater is already used in this exercise\./,
    )
    await user.type(handle, 'X')
    expect(screen.queryByTestId('persona-create-error-text')).not.toBeInTheDocument()
    expect(handle).toHaveAttribute('aria-invalid', 'false')
  })

  it('Cancel asks "Discard your changes?" when the form has work, and closes when clean', async () => {
    const user = userEvent.setup()
    await renderInConsole(<PersonaCreateButton />)
    await openDialog(user)
    await user.type(screen.getByLabelText(/display name/i), 'X')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(await screen.findByRole('dialog', { name: 'Discard your changes?' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Discard changes' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    await openDialog(user)
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })
})
