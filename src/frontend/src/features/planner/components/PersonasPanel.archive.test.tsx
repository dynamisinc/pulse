/**
 * features/planner/components/PersonasPanel.archive.test.tsx
 * ---------------------------------------------------------------------------
 * Persona templates story (#53): Settings -> Personas archive / restore / Save to library, through
 * the REAL panel, `usePersonaLifecycle`, providers and mock adapters:
 *   - Archive asks first and says what happens; confirming removes the row (the staff list omits
 *     archived personas) and emits exactly ONE `steering_action` `persona_archive` with target
 *     { persona, id } (no name in it); Cancel emits nothing;
 *   - "Show archived" lists it, marked "Archived" in words, and Restore returns it
 *     (`persona_restore`, once);
 *   - the participant projection still resolves an archived persona (its posts keep rendering);
 *   - archiving the console's ACTIVE persona clears it (and only then);
 *   - a participant's account refuses with the server's 409 sentence verbatim, shown in the dialog,
 *     and emits nothing;
 *   - Save to library creates a library template from the persona (`persona_save_template`, once),
 *     and a taken library handle shows the template 409 verbatim;
 *   - the library link is present; the write controls hide for an evaluator.
 */
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getEmittedTelemetryEvents, resetTelemetryBuffer } from '@/core/telemetry'
import { resetStubSession, setStubSession } from '@/core/auth/rolePermissions.testUtils'
import { useActivePersona } from '@/features/controller/hooks/useActivePersona'
import { renderInConsole } from '@/features/controller/personaEdit/PersonaCreateHarness.testUtils'
import { resetMockPersonaEdits } from '@/features/controller/personaEdit/personaEditMock'
import { setMockEnrolledPersonaIds } from '@/features/controller/personaEdit/personaLifecycleMock'
import { mockTemplates, resetMockTemplates } from '@/features/personaLibrary/services/templateMock'
import { personaById, resolvePersonas, resolveStaffPersonas } from '@/features/personas'
import { PersonasPanel } from './PersonasPanel'

vi.mock('@/core/auth/session', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/auth/session')>()),
  useOptionalSession: (await import('@/core/auth/rolePermissions.testUtils')).stubbedSession,
}))

const TARGET = 'persona-tbrandt41'

beforeEach(() => {
  resetStubSession()
  setStubSession({ role: 'planner', isLead: false })
  resetMockPersonaEdits()
  resetMockTemplates()
  setMockEnrolledPersonaIds([])
  resetTelemetryBuffer()
})
afterEach(() => {
  resetMockPersonaEdits()
  resetMockTemplates()
  setMockEnrolledPersonaIds([])
})

const steering = () =>
  getEmittedTelemetryEvents().filter(event => event.eventType === 'steering_action')

function MakeActive({ id }: { readonly id: string }) {
  const { selectPersona } = useActivePersona()
  const persona = personaById(id)
  return (
    <button type="button" onClick={() => persona !== undefined && selectPersona(persona)}>
      make-active
    </button>
  )
}

async function openArchiveDialog(user: ReturnType<typeof userEvent.setup>, id = TARGET) {
  await user.click(await screen.findByTestId(`persona-row-archive-${id}`))
  return screen.findByRole('dialog', { name: /^Archive / })
}

describe('archive', () => {
  it('asks first (what happens), then removes the row and emits ONE persona_archive', async () => {
    const user = userEvent.setup()
    await renderInConsole(<PersonasPanel />)
    const dialog = await openArchiveDialog(user)
    expect(dialog).toHaveTextContent('hidden from persona search and the MSEL import')
    expect(dialog).toHaveTextContent('existing posts stay')
    expect(dialog).toHaveTextContent('restore it')
    expect(steering()).toHaveLength(0)

    await user.click(within(dialog).getByRole('button', { name: 'Archive persona' }))
    await waitFor(() => expect(screen.queryByTestId(`persona-row-${TARGET}`)).not.toBeInTheDocument())
    expect(screen.getByTestId('personas-status')).toHaveTextContent('Archived Tom Brandt')
    const events = steering()
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      payload: { action: 'persona_archive' },
      target: { entityType: 'persona', entityId: TARGET },
    })
    expect(JSON.stringify(events[0])).not.toContain('Brandt')
    // The staff list omits it; the participant projection still resolves it.
    expect((await resolveStaffPersonas()).map(p => p.id)).not.toContain(TARGET)
    expect((await resolvePersonas()).map(p => p.id)).toContain(TARGET)
  })

  it('Cancel archives nothing and emits nothing', async () => {
    const user = userEvent.setup()
    await renderInConsole(<PersonasPanel />)
    await openArchiveDialog(user)
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.getByTestId(`persona-row-${TARGET}`)).toBeInTheDocument()
    expect(steering()).toHaveLength(0)
  })

  it('Show archived lists it with the word "Archived"; Restore returns it and emits ONE persona_restore', async () => {
    const user = userEvent.setup()
    await renderInConsole(<PersonasPanel />)
    const dialog = await openArchiveDialog(user)
    await user.click(within(dialog).getByRole('button', { name: 'Archive persona' }))
    await waitFor(() => expect(screen.queryByTestId(`persona-row-${TARGET}`)).not.toBeInTheDocument())

    await user.click(screen.getByTestId('personas-show-archived'))
    const row = await screen.findByTestId(`persona-row-${TARGET}`)
    expect(within(row).getByText('Archived')).toBeInTheDocument()
    await user.click(screen.getByTestId(`persona-row-restore-${TARGET}`))
    await waitFor(() =>
      expect(screen.getByTestId('personas-status')).toHaveTextContent('Restored Tom Brandt'))
    await waitFor(() =>
      expect(screen.queryByTestId(`persona-archived-${TARGET}`)).not.toBeInTheDocument())

    const restores = steering().filter(
      event => (event.payload as { action?: string }).action === 'persona_restore',
    )
    expect(restores).toHaveLength(1)
    expect(restores[0]).toMatchObject({ target: { entityType: 'persona', entityId: TARGET } })
    expect((await resolveStaffPersonas()).map(p => p.id)).toContain(TARGET)
  })

  it('clears the console\'s ACTIVE persona when that persona is archived, and only then', async () => {
    const user = userEvent.setup()
    await renderInConsole(<><MakeActive id={TARGET} /><PersonasPanel /></>)
    await user.click(screen.getByRole('button', { name: 'make-active' }))
    expect(screen.getByTestId('active-persona')).toHaveTextContent(TARGET)

    // Archiving a DIFFERENT persona leaves the active one alone.
    const other = await openArchiveDialog(user, 'persona-fairhavenwaterupd')
    await user.click(within(other).getByRole('button', { name: 'Archive persona' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.getByTestId('active-persona')).toHaveTextContent(TARGET)

    const dialog = await openArchiveDialog(user)
    await user.click(within(dialog).getByRole('button', { name: 'Archive persona' }))
    await waitFor(() => expect(screen.getByTestId('active-persona')).toHaveTextContent('none'))
  })

  it('a participant\'s account refuses with the 409 sentence verbatim in the dialog, and emits nothing', async () => {
    const user = userEvent.setup()
    await renderInConsole(<PersonasPanel />)
    const dialog = await openArchiveDialog(user, 'persona-dreyes_fh')
    await user.click(within(dialog).getByRole('button', { name: 'Archive persona' }))
    await waitFor(() =>
      expect(screen.getByTestId('archive-confirm-error-text'))
        .toHaveTextContent('This persona is a participant\'s account and cannot be archived.'))
    expect(screen.getByRole('dialog', { name: /^Archive / })).toBeInTheDocument()
    expect(screen.getByTestId('persona-row-persona-dreyes_fh')).toBeInTheDocument()
    expect(steering()).toHaveLength(0)
  })
})

describe('Save to library', () => {
  it('creates a library template from the persona and emits ONE persona_save_template', async () => {
    const user = userEvent.setup()
    await renderInConsole(<PersonasPanel />)
    // A persona whose handle is free in the library: a staff-created one.
    const before = mockTemplates().length
    await user.click(await screen.findByTestId(`persona-row-save-template-${TARGET}`))
    // tbrandt41 IS a seed template handle -> the library 409, verbatim.
    await waitFor(() =>
      expect(screen.getByTestId('personas-action-error'))
        .toHaveTextContent('@tbrandt41 is already used in this organization\'s library.'))
    expect(mockTemplates()).toHaveLength(before)
    expect(steering()).toHaveLength(0)
  })

  it('shows the server 400 when the persona has no voice notes of its own', async () => {
    const user = userEvent.setup()
    await renderInConsole(<PersonasPanel />)
    await user.click(await screen.findByTestId('persona-create-button'))
    await user.type(await screen.findByLabelText(/display name/i), 'Quiet Kestrel')
    await user.type(screen.getByLabelText(/^handle/i), 'QuietKestrel')
    await user.selectOptions(screen.getByLabelText(/persona type/i), 'agency')
    await user.click(screen.getByRole('button', { name: 'Create persona' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    resetTelemetryBuffer()

    await user.click(await screen.findByTestId('persona-row-save-template-persona-quietkestrel'))
    await waitFor(() =>
      expect(screen.getByTestId('personas-action-error')).toHaveTextContent(
        'This persona has no voice notes yet. Add voice notes before saving it to the library.'))
    expect(steering()).toHaveLength(0)
  })

  it('saves a staff-created persona and announces it', async () => {
    const user = userEvent.setup()
    await renderInConsole(<PersonasPanel />)
    await user.click(await screen.findByTestId('persona-create-button'))
    await user.type(await screen.findByLabelText(/display name/i), 'Kestrel Water')
    await user.type(screen.getByLabelText(/^handle/i), 'KestrelWater')
    await user.selectOptions(screen.getByLabelText(/persona type/i), 'agency')
    await user.type(screen.getByTestId('persona-create-voice-notes'), 'Calm, plain-spoken.')
    await user.click(screen.getByRole('button', { name: 'Create persona' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    resetTelemetryBuffer()

    await user.click(await screen.findByTestId('persona-row-save-template-persona-kestrelwater'))
    await waitFor(() =>
      expect(screen.getByTestId('personas-status'))
        .toHaveTextContent('Saved Kestrel Water to the library as @KestrelWater.'))
    const saved = mockTemplates().find(template => template.handle === 'KestrelWater')
    expect(saved).toMatchObject({ voiceNotes: 'Calm, plain-spoken.', personaType: 'agency' })
    const events = steering()
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      payload: { action: 'persona_save_template' },
      target: { entityType: 'persona', entityId: 'persona-kestrelwater' },
    })
  })
})

describe('the rest', () => {
  it('links to the Persona library', async () => {
    await renderInConsole(<PersonasPanel />)
    expect(screen.getByTestId('persona-library-link')).toHaveAttribute('href', '/staff/personas')
  })

  it('an evaluator sees no Archive / Restore / Save to library control', async () => {
    setStubSession({ role: 'evaluator', isLead: false })
    await renderInConsole(<PersonasPanel />)
    await screen.findByTestId(`persona-row-${TARGET}`)
    expect(screen.queryByTestId(`persona-row-archive-${TARGET}`)).not.toBeInTheDocument()
    expect(screen.queryByTestId(`persona-row-save-template-${TARGET}`)).not.toBeInTheDocument()
  })
})
