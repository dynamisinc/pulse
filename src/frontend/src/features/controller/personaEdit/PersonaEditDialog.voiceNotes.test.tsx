/**
 * features/controller/personaEdit/PersonaEditDialog.voiceNotes.test.tsx
 * ---------------------------------------------------------------------------
 * Persona templates story (#53), the edit-dialog half: VOICE NOTES and BACKSTORY are editable on
 * the persona itself (its own copy). The fields show the persona's current values, the merge-patch
 * carries only what changed (`null` clears, never `""`), an over-long value is refused inline
 * (4000), and the saved persona keeps the notes (parsed tolerantly from the 200 body).
 */
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetTelemetryBuffer } from '@/core/telemetry'
import { SEEDED_PERSONAS, type StaffPersona } from '@/features/personas'
import { resolveVoiceNotes } from '../services/personaVoice'
import { createPersona } from './personaCreateService'
import { renderPersonaEdit } from './PersonaEditHarness.testUtils'
import { resetMockPersonaEdits } from './personaEditMock'
import { parseStaffPersonaResponse, patchPersona } from './personaEditService'

vi.mock('./personaEditService', async importOriginal => {
  const actual = await importOriginal<typeof import('./personaEditService')>()
  return { ...actual, patchPersona: vi.fn(actual.patchPersona) }
})
const mockedPatch = vi.mocked(patchPersona)

beforeEach(() => {
  resetMockPersonaEdits()
  resetTelemetryBuffer()
  mockedPatch.mockClear()
})
afterEach(() => resetMockPersonaEdits())

async function withNotes(): Promise<StaffPersona> {
  return createPersona({
    displayName: 'Kestrel Water',
    handle: 'Kestrel',
    personaType: 'agency',
    audienceBand: 'large',
    verified: false,
    voiceNotes: 'Calm and procedural.',
    backstory: 'Founded 1952.',
  })
}

async function open(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByTestId('persona-edit-button'))
  await screen.findByRole('dialog', { name: 'Edit persona' })
}
const save = () => screen.getByRole('button', { name: /^Sav(e|ing…)$/ })

describe('inherited voice notes', () => {
  const seeded = (): StaffPersona => {
    const found = SEEDED_PERSONAS.find(
      persona => !persona.voiceNotes?.trim() && resolveVoiceNotes(persona) !== undefined,
    )
    if (found === undefined) throw new Error('no seed persona inherits notes')
    return found
  }

  it('pre-fills the seed template notes with the hint, and an untouched save sends no patch', async () => {
    const user = userEvent.setup()
    const persona = seeded()
    await renderPersonaEdit(persona)
    await open(user)
    expect(screen.getByTestId('persona-edit-voice-notes')).toHaveValue(resolveVoiceNotes(persona))
    expect(screen.getByText(
      'Inherited from the seed cast; saving keeps them as this persona\'s own.',
    )).toBeInTheDocument()
    expect(save()).toBeDisabled()
    expect(mockedPatch).not.toHaveBeenCalled()
  })

  it('editing the inherited text sends it as the persona\'s own', async () => {
    const user = userEvent.setup()
    await renderPersonaEdit(seeded())
    await open(user)
    await user.type(screen.getByTestId('persona-edit-voice-notes'), ' Extra.')
    await user.click(save())
    await waitFor(() => expect(mockedPatch).toHaveBeenCalledTimes(1))
    expect(Object.keys(mockedPatch.mock.calls[0]?.[1] ?? {})).toEqual(['voiceNotes'])
  })
})

describe('the voice notes and backstory fields', () => {
  it('show the persona\'s own values; saving an untouched dialog is a no-op', async () => {
    const user = userEvent.setup()
    await renderPersonaEdit(await withNotes())
    await open(user)
    expect(screen.getByTestId('persona-edit-voice-notes')).toHaveValue('Calm and procedural.')
    expect(screen.getByTestId('persona-edit-backstory')).toHaveValue('Founded 1952.')
    expect(save()).toBeDisabled()
  })

  it('sends only the changed field; the persona keeps the new notes', async () => {
    const user = userEvent.setup()
    await renderPersonaEdit(await withNotes())
    await open(user)
    const notes = screen.getByTestId('persona-edit-voice-notes')
    await user.clear(notes)
    await user.type(notes, 'Warm, short sentences.')
    await user.click(save())
    await waitFor(() => expect(mockedPatch).toHaveBeenCalledTimes(1))
    expect(mockedPatch.mock.calls[0]?.[1]).toEqual({ voiceNotes: 'Warm, short sentences.' })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(SEEDED_PERSONAS.find(persona => persona.handle === 'Kestrel')?.voiceNotes)
      .toBe('Warm, short sentences.')
  })

  it('emptying a field sends null (never ""), clearing it', async () => {
    const user = userEvent.setup()
    await renderPersonaEdit(await withNotes())
    await open(user)
    await user.clear(screen.getByTestId('persona-edit-backstory'))
    await user.click(save())
    await waitFor(() => expect(mockedPatch).toHaveBeenCalledTimes(1))
    expect(mockedPatch.mock.calls[0]?.[1]).toEqual({ backstory: null })
    await waitFor(() =>
      expect(SEEDED_PERSONAS.find(persona => persona.handle === 'Kestrel')).not.toHaveProperty('backstory'))
  })

  it('refuses more than 4000 characters inline and blocks Save', async () => {
    const user = userEvent.setup()
    await renderPersonaEdit(await withNotes())
    await open(user)
    const notes = screen.getByTestId('persona-edit-voice-notes')
    await user.clear(notes)
    await user.click(notes)
    await user.paste('a'.repeat(4001))
    expect(await screen.findByText(/Voice notes must be at most 4000 characters/))
      .toBeInTheDocument()
    expect(save()).toBeDisabled()
    expect(screen.getByTestId('persona-edit-voice-notes-counter')).toHaveTextContent('4001/4000')
  })
})

describe('parseStaffPersonaResponse — voice notes, backstory, archived', () => {
  it('reads strings and a literal archived true; nulls and junk are absent', async () => {
    const base = await withNotes()
    const parsed = parseStaffPersonaResponse({ ...base, archived: true }, base.id)
    expect(parsed).toMatchObject({ voiceNotes: 'Calm and procedural.', backstory: 'Founded 1952.', archived: true })
    const cleared = parseStaffPersonaResponse(
      { ...base, voiceNotes: null, backstory: null, archived: 'yes' }, base.id)
    expect(cleared).not.toHaveProperty('voiceNotes')
    expect(cleared).not.toHaveProperty('backstory')
    expect(cleared).not.toHaveProperty('archived')
    expect(parseStaffPersonaResponse({ ...base, voiceNotes: 5 }, base.id)).toBeUndefined()
  })
})
