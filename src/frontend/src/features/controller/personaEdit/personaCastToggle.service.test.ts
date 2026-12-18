/**
 * features/controller/personaEdit/personaCastToggle.service.test.ts
 * Engine cast toggle (#971), the data half: the staff mapper keeps `castable` only when the wire
 * value is a literal boolean, and the mock adapter mirrors the server (idempotent, the two 409
 * sentences, the 404, the 400) through `setPersonaCastable`.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SEEDED_PERSONAS, toParticipantPersona, type StaffPersona } from '@/features/personas'
import { resetMockPersonaEdits, updateMockPersona } from './personaEditMock'
import { PERSONA_LIFECYCLE_MESSAGES, setMockEnrolledPersonaIds } from './personaLifecycleMock'
import { archivePersona, setPersonaCastable } from './personaLifecycleService'
import { parseStaffPersonaResponse, PersonaEditError } from './personaEditService'

const TARGET = 'persona-tbrandt41'
const BASE: StaffPersona = SEEDED_PERSONAS.find(p => p.id === TARGET) as StaffPersona

beforeEach(() => {
  resetMockPersonaEdits()
  setMockEnrolledPersonaIds([])
  updateMockPersona({ ...BASE, castable: false })
})
afterEach(() => {
  resetMockPersonaEdits()
  setMockEnrolledPersonaIds([])
})

describe('parseStaffPersonaResponse castable', () => {
  const wire = { ...BASE }
  it('keeps true and false', () => {
    expect(parseStaffPersonaResponse({ ...wire, castable: true }, TARGET)?.castable).toBe(true)
    expect(parseStaffPersonaResponse({ ...wire, castable: false }, TARGET)?.castable).toBe(false)
  })
  it.each([[null], ['true'], [1], [{}]])('leaves %j undefined (only a boolean counts)', value => {
    const parsed = parseStaffPersonaResponse({ ...wire, castable: value }, TARGET)
    expect(parsed).toBeDefined()
    expect(parsed?.castable).toBeUndefined()
    expect('castable' in (parsed ?? {})).toBe(false)
  })
  it('is absent when the member is absent', () => {
    expect(parseStaffPersonaResponse(wire, TARGET)?.castable).toBeUndefined()
  })
  it('never reaches a participant projection', () => {
    expect('castable' in toParticipantPersona({ ...BASE, castable: true } as StaffPersona)).toBe(false)
  })
})

describe('setPersonaCastable (mock parity)', () => {
  it('switches on and off, returning the staff persona', async () => {
    expect((await setPersonaCastable(TARGET, true))?.castable).toBe(true)
    expect((await setPersonaCastable(TARGET, false))?.castable).toBe(false)
  })

  it('is idempotent', async () => {
    await setPersonaCastable(TARGET, true)
    expect((await setPersonaCastable(TARGET, true))?.castable).toBe(true)
  })

  it('refuses a participant-bound persona with the exact sentence', async () => {
    setMockEnrolledPersonaIds([TARGET])
    await expect(setPersonaCastable(TARGET, true)).rejects.toMatchObject({
      message: 'This persona is a participant\'s account, so the AI cannot also post as it.',
    })
    expect(PERSONA_LIFECYCLE_MESSAGES.castBound).toBe(
      'This persona is a participant\'s account, so the AI cannot also post as it.',
    )
  })

  it('refuses an archived persona with the exact sentence', async () => {
    await archivePersona(TARGET)
    await expect(setPersonaCastable(TARGET, true)).rejects.toMatchObject({
      message: 'This persona is archived. Restore it before adding it to the AI cast.',
    })
  })

  it('404s an unknown persona', async () => {
    const failure = await setPersonaCastable('persona-nope', true).catch((e: unknown) => e)
    expect(failure).toBeInstanceOf(PersonaEditError)
    expect((failure as PersonaEditError).status).toBe(404)
  })
})
