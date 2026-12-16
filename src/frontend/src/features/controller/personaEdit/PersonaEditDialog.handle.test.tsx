/**
 * features/controller/personaEdit/PersonaEditDialog.handle.test.tsx
 * ---------------------------------------------------------------------------
 * Persona create (#55), the edit-dialog half: a staff-created persona (`createdByStaff`) shows its
 * handle as an EDITABLE field (same rule as create) and sends `handle` in the merge-patch only
 * when it changed; a seeded persona's handle stays read-only. The server's 409 ("This handle can
 * no longer change: the persona has already been used.") is shown verbatim; the mock adapter
 * answers it for a seeded persona and for a taken handle.
 */
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetTelemetryBuffer } from '@/core/telemetry'
import { SEEDED_PERSONAS, type StaffPersona } from '@/features/personas'
import { createPersona } from './personaCreateService'
import { renderPersonaEdit } from './PersonaEditHarness.testUtils'
import { resetMockPersonaEdits } from './personaEditMock'
import { PersonaEditError, parseStaffPersonaResponse, patchPersona } from './personaEditService'

vi.mock('./personaEditService', async importOriginal => {
  const actual = await importOriginal<typeof import('./personaEditService')>()
  return { ...actual, patchPersona: vi.fn(actual.patchPersona) }
})
const mockedPatch = vi.mocked(patchPersona)

const LOCKED = 'This handle can no longer change: the persona has already been used.'

beforeEach(() => {
  resetMockPersonaEdits()
  resetTelemetryBuffer()
  mockedPatch.mockClear()
})
afterEach(() => resetMockPersonaEdits())

async function staffCreated(handle = 'Kestrel'): Promise<StaffPersona> {
  return createPersona({
    displayName: 'Kestrel Water',
    handle,
    personaType: 'agency',
    audienceBand: 'large',
    verified: false,
  })
}

const handleField = () => screen.getByTestId('persona-edit-handle')
const saveButton = () => screen.getByRole('button', { name: /^Sav(e|ing…)$/ })

async function open(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByTestId('persona-edit-button'))
  await screen.findByRole('dialog', { name: 'Edit persona' })
}

describe('parseStaffPersonaResponse — createdByStaff', () => {
  it('reads a literal true tolerantly; anything else is absent', async () => {
    const created = await staffCreated()
    expect(parseStaffPersonaResponse({ ...created }, created.id)?.createdByStaff).toBe(true)
    expect(parseStaffPersonaResponse({ ...created, createdByStaff: false }, created.id))
      .not.toHaveProperty('createdByStaff')
    expect(parseStaffPersonaResponse({ ...created, createdByStaff: 'yes' }, created.id))
      .not.toHaveProperty('createdByStaff')
    const { createdByStaff: _omit, ...without } = created
    expect(parseStaffPersonaResponse(without, created.id)).toBeDefined()
  })
})

describe('the handle field', () => {
  it('stays READ-ONLY for a seeded persona', async () => {
    const user = userEvent.setup()
    const seeded = SEEDED_PERSONAS.find(persona => persona.id === 'persona-fairhavenwater')
    if (seeded === undefined) throw new Error('seed missing')
    await renderPersonaEdit(seeded)
    await open(user)
    expect(handleField()).toHaveAttribute('readonly')
    expect(handleField()).toHaveValue('@FairhavenWater')
  })

  it('is EDITABLE for a staff-created persona, and sends handle only when it changed', async () => {
    const user = userEvent.setup()
    const created = await staffCreated('Kestrl')
    await renderPersonaEdit(created)
    await open(user)
    expect(handleField()).not.toHaveAttribute('readonly')
    expect(handleField()).toHaveValue('Kestrl')

    // Unchanged handle: a name change alone does not send it.
    await user.type(screen.getByLabelText(/display name/i), ' II')
    await user.click(saveButton())
    await waitFor(() => expect(mockedPatch).toHaveBeenCalledTimes(1))
    expect(mockedPatch.mock.calls[0]?.[1]).toEqual({ displayName: 'Kestrel Water II' })
  })

  it('fixes a typo: sends the new handle (no @), and the directory shows it', async () => {
    const user = userEvent.setup()
    const created = await staffCreated('Kestrl')
    await renderPersonaEdit(created)
    await open(user)
    await user.clear(handleField())
    await user.type(handleField(), '@Kestrel')
    await user.click(saveButton())
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(mockedPatch.mock.calls[0]?.[1]).toEqual({ handle: 'Kestrel' })
    expect(SEEDED_PERSONAS.find(persona => persona.id === created.id)?.handle).toBe('Kestrel')
  })

  it('blocks Save on an invalid handle with the inline rule, sending nothing', async () => {
    const user = userEvent.setup()
    await renderPersonaEdit(await staffCreated())
    await open(user)
    await user.clear(handleField())
    await user.type(handleField(), 'no good')
    expect(screen.getByText(/letters A-Z, numbers 0-9 and underscores/)).toBeInTheDocument()
    expect(saveButton()).toBeDisabled()
    expect(mockedPatch).not.toHaveBeenCalled()
  })

  it('shows the server 409 "can no longer change" sentence verbatim and keeps the edit', async () => {
    const user = userEvent.setup()
    await renderPersonaEdit(await staffCreated())
    await open(user)
    mockedPatch.mockRejectedValueOnce(new PersonaEditError('conflict', LOCKED, { status: 409 }))
    await user.clear(handleField())
    await user.type(handleField(), 'Other')
    await user.click(saveButton())
    expect(await screen.findByTestId('persona-edit-error-text')).toHaveTextContent(LOCKED)
    expect(handleField()).toHaveValue('Other')
  })
})

describe('the mock adapter (handle patch)', () => {
  it('refuses a seeded persona with the 409 text, a taken handle with the taken text, allows a case change', async () => {
    await expect(patchPersona('persona-fairhavenwater', { handle: 'Nope' })).rejects.toMatchObject({
      kind: 'conflict',
      message: LOCKED,
    })
    const created = await staffCreated('Mine')
    await expect(patchPersona(created.id, { handle: 'fairhavenwater' })).rejects.toMatchObject({
      kind: 'conflict',
      message: '@fairhavenwater is already used in this exercise.',
    })
    await expect(patchPersona(created.id, { handle: 'MINE' })).resolves.toMatchObject({
      handle: 'MINE',
      id: created.id,
    })
  })
})
