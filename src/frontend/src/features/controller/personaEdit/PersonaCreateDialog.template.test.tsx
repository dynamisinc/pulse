/**
 * features/controller/personaEdit/PersonaCreateDialog.template.test.tsx
 * ---------------------------------------------------------------------------
 * Persona templates story (#53): "Start from a template" in the create dialog, through the REAL
 * dialog, hooks, providers and mock adapters.
 *   - a searchable select of ACTIVE library templates (an archived one is not offered);
 *   - choosing one PRE-FILLS every field (name, handle, type, audience, verified, bio, voice notes,
 *     backstory) and the request SENDS its `templateId`;
 *   - the created persona is a SNAPSHOT: it holds what the form held, and a later template edit or
 *     archive never changes it;
 *   - voice notes / backstory are optional plain fields without a template (no `templateId` sent);
 *   - an unchanged template handle that this exercise already uses shows the 409 on Handle.
 */
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetStubSession, setStubSession } from '@/core/auth/rolePermissions.testUtils'
import { archiveTemplate, patchTemplate } from '@/features/personaLibrary/services/templateService'
import { resetMockTemplates, mockTemplateById } from '@/features/personaLibrary/services/templateMock'
import { SEEDED_PERSONAS } from '@/features/personas'
import { PersonaCreateButton } from './PersonaCreateButton'
import { renderInConsole } from './PersonaCreateHarness.testUtils'
import { resetMockPersonaEdits } from './personaEditMock'
import { createPersona } from './personaCreateService'

vi.mock('@/core/auth/session', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/auth/session')>()),
  useOptionalSession: (await import('@/core/auth/rolePermissions.testUtils')).stubbedSession,
}))
vi.mock('./personaCreateService', async importOriginal => {
  const actual = await importOriginal<typeof import('./personaCreateService')>()
  return { ...actual, createPersona: vi.fn(actual.createPersona) }
})
const mockedCreate = vi.mocked(createPersona)

beforeEach(() => {
  mockedCreate.mockClear()
  resetStubSession()
  setStubSession({ role: 'planner', isLead: false })
  resetMockPersonaEdits()
  resetMockTemplates()
})
afterEach(() => {
  resetMockPersonaEdits()
  resetMockTemplates()
})

type User = ReturnType<typeof userEvent.setup>

async function openDialog(user: User) {
  await user.click(screen.getByTestId('persona-create-button'))
  return screen.findByRole('dialog', { name: 'New persona' })
}

async function chooseTemplate(user: User, search: string, option: RegExp) {
  const box = screen.getByRole('combobox', { name: /start from a template/i })
  await user.click(box)
  await user.type(box, search)
  await user.click(await screen.findByRole('option', { name: option }))
}

const value = (testId: string) =>
  (screen.getByTestId(testId) as HTMLInputElement | HTMLTextAreaElement).value

describe('start from a template', () => {
  it('pre-fills every field from the template and sends its templateId', async () => {
    const user = userEvent.setup()
    await renderInConsole(<PersonaCreateButton />)
    await openDialog(user)
    await chooseTemplate(user, 'Newsline', /Newsline 7/)

    const template = mockTemplateById('tmpl-newsline7')
    if (template === undefined) throw new Error('no seed template')
    expect(value('persona-create-display-name')).toBe(template.displayName)
    expect(value('persona-create-handle')).toBe(template.handle)
    expect(value('persona-create-type')).toBe(template.personaType)
    expect(value('persona-create-band')).toBe(template.audienceBand)
    expect(screen.getByRole('checkbox', { name: /verified/i })).toBeChecked()
    expect(value('persona-create-bio')).toBe(template.bio)
    expect(value('persona-create-voice-notes')).toBe(template.voiceNotes)

    // This exercise already has @Newsline7: change the handle, then create.
    const handle = screen.getByTestId('persona-create-handle')
    await user.clear(handle)
    await user.type(handle, 'Newsline7Bis')
    await user.click(screen.getByRole('button', { name: 'Create persona' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    expect(mockedCreate).toHaveBeenCalledTimes(1)
    expect(mockedCreate.mock.calls[0]?.[0]).toMatchObject({
      templateId: 'tmpl-newsline7',
      handle: 'Newsline7Bis',
      voiceNotes: template.voiceNotes,
      bio: template.bio,
    })
    const created = SEEDED_PERSONAS.find(persona => persona.handle === 'Newsline7Bis')
    expect(created).toMatchObject({ templateId: 'tmpl-newsline7', voiceNotes: template.voiceNotes })
  })

  it('is a SNAPSHOT: a later template edit never changes the created persona', async () => {
    const user = userEvent.setup()
    await renderInConsole(<PersonaCreateButton />)
    await openDialog(user)
    await chooseTemplate(user, 'Scoop', /The Scoop/)
    const handle = screen.getByTestId('persona-create-handle')
    await user.clear(handle)
    await user.type(handle, 'ScoopTwo')
    await user.click(screen.getByRole('button', { name: 'Create persona' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    const before = SEEDED_PERSONAS.find(persona => persona.handle === 'ScoopTwo')?.voiceNotes
    expect(before).toBeTruthy()

    await patchTemplate('tmpl-thescoophq', { voiceNotes: 'Completely rewritten.' })
    await archiveTemplate('tmpl-thescoophq')
    expect(SEEDED_PERSONAS.find(persona => persona.handle === 'ScoopTwo')?.voiceNotes).toBe(before)
  })

  it('does not offer an archived template', async () => {
    const user = userEvent.setup()
    await archiveTemplate('tmpl-newsline7')
    await renderInConsole(<PersonaCreateButton />)
    await openDialog(user)
    const box = screen.getByRole('combobox', { name: /start from a template/i })
    await user.click(box)
    await user.type(box, 'Newsline')
    expect(screen.queryByRole('option', { name: /Newsline 7/ })).not.toBeInTheDocument()
    expect(screen.getByText('No active templates match.')).toBeInTheDocument()
  })

  it('an unchanged template handle this exercise already uses shows the 409 verbatim on Handle', async () => {
    const user = userEvent.setup()
    await renderInConsole(<PersonaCreateButton />)
    const dialog = await openDialog(user)
    await chooseTemplate(user, 'Newsline', /Newsline 7/)
    await user.click(within(dialog).getByRole('button', { name: 'Create persona' }))
    await waitFor(() =>
      expect(screen.getByTestId('persona-create-error-text'))
        .toHaveTextContent('@Newsline7 is already used in this exercise.'))
    expect(screen.getByTestId('persona-create-handle')).toHaveFocus()
  })
})

describe('voice notes and backstory without a template', () => {
  it('are optional plain fields; no templateId is sent', async () => {
    const user = userEvent.setup()
    await renderInConsole(<PersonaCreateButton />)
    await openDialog(user)
    await user.type(screen.getByLabelText(/display name/i), 'Quick Citizen')
    await user.type(screen.getByLabelText(/^handle/i), 'quick_citizen')
    await user.selectOptions(screen.getByLabelText(/persona type/i), 'citizen')
    await user.type(screen.getByTestId('persona-create-voice-notes'), 'Chatty, lots of emoji.')
    await user.type(screen.getByTestId('persona-create-backstory'), 'Lives by the river.')
    await user.click(screen.getByRole('button', { name: 'Create persona' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    const body = mockedCreate.mock.calls[0]?.[0]
    expect(body).toMatchObject({ voiceNotes: 'Chatty, lots of emoji.', backstory: 'Lives by the river.' })
    expect(body).not.toHaveProperty('templateId')
    expect(SEEDED_PERSONAS.find(persona => persona.handle === 'quick_citizen'))
      .toMatchObject({ voiceNotes: 'Chatty, lots of emoji.', backstory: 'Lives by the river.' })
  })

  it('an over-long voice-notes block is refused inline and nothing is sent', async () => {
    const user = userEvent.setup()
    await renderInConsole(<PersonaCreateButton />)
    await openDialog(user)
    await user.type(screen.getByLabelText(/display name/i), 'X')
    await user.type(screen.getByLabelText(/^handle/i), 'x_long')
    await user.selectOptions(screen.getByLabelText(/persona type/i), 'citizen')
    const notes = screen.getByTestId('persona-create-voice-notes')
    await user.click(notes)
    await user.paste('a'.repeat(4001))
    await user.click(screen.getByRole('button', { name: 'Create persona' }))
    expect(await screen.findByText(/Voice notes must be at most 4000 characters/))
      .toBeInTheDocument()
    expect(mockedCreate).not.toHaveBeenCalled()
    // Only the long-text field is invalid, so focus lands on it (not left on the button).
    expect(notes).toHaveFocus()
  })

  it('focuses the FIRST invalid long-text field (bio before backstory)', async () => {
    const user = userEvent.setup()
    await renderInConsole(<PersonaCreateButton />)
    await openDialog(user)
    await user.type(screen.getByLabelText(/display name/i), 'X')
    await user.type(screen.getByLabelText(/^handle/i), 'x_focus')
    await user.selectOptions(screen.getByLabelText(/persona type/i), 'citizen')
    await user.click(screen.getByTestId('persona-create-backstory'))
    await user.paste('b'.repeat(4001))
    await user.click(screen.getByTestId('persona-create-bio'))
    await user.paste('a'.repeat(513))
    await user.click(screen.getByRole('button', { name: 'Create persona' }))
    await waitFor(() => expect(screen.getByTestId('persona-create-bio')).toHaveFocus())
    expect(mockedCreate).not.toHaveBeenCalled()
  })
})
