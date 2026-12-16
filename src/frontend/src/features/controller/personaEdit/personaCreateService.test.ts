/**
 * features/controller/personaEdit/personaCreateService.test.ts
 * Persona create (#55): the service seam — error mapping (400/409 verbatim, staff copy for the
 * rest) and the mock adapter's contract.
 */
import axios, { AxiosError, type AxiosResponse } from 'axios'
import { afterEach, describe, expect, it } from 'vitest'
import { SEEDED_PERSONAS } from '@/features/personas'
import { createPersona, PERSONA_CREATE_ERROR_TEXT, toPersonaCreateError } from './personaCreateService'
import { resetMockPersonaEdits } from './personaEditMock'

afterEach(() => resetMockPersonaEdits())

function httpError(status: number, data: unknown): AxiosError {
  const response = { status, data, statusText: '', headers: {}, config: {} } as AxiosResponse
  return new AxiosError('x', 'ERR_BAD_REQUEST', undefined, null, response)
}

describe('toPersonaCreateError', () => {
  it('shows a 400 and a 409 sentence verbatim', () => {
    expect(toPersonaCreateError(httpError(409, '@Kestrel is already used in this exercise.')))
      .toMatchObject({ kind: 'conflict', message: '@Kestrel is already used in this exercise.' })
    expect(toPersonaCreateError(httpError(400, 'handle must be 1 to 30 letters.')))
      .toMatchObject({ kind: 'rejected', message: 'handle must be 1 to 30 letters.' })
  })

  it('maps 403, 5xx and a network failure to staff copy', () => {
    expect(toPersonaCreateError(httpError(403, ''))).toMatchObject({
      kind: 'forbidden',
      message: PERSONA_CREATE_ERROR_TEXT.forbidden,
    })
    expect(toPersonaCreateError(httpError(500, ''))).toMatchObject({ kind: 'server' })
    const network = new AxiosError('Network Error')
    expect(axios.isAxiosError(network)).toBe(true)
    expect(toPersonaCreateError(network)).toMatchObject({ kind: 'network' })
  })
})

describe('createPersona (mock adapter): null members answer the SERVER create texts', () => {
  const base = { displayName: 'N', handle: 'ok', personaType: 'citizen', audienceBand: 'nano', verified: false }
  const post = (body: Record<string, unknown>) => createPersona(body as never)

  it('handle null is "handle is required."', async () => {
    await expect(post({ ...base, handle: null })).rejects.toMatchObject({
      kind: 'rejected', message: 'handle is required.',
    })
  })
  it('personaType null is "personaType is required."', async () => {
    await expect(post({ ...base, personaType: null })).rejects.toMatchObject({
      kind: 'rejected', message: 'personaType is required.',
    })
  })
  it('verified null is "verified cannot be null."', async () => {
    await expect(post({ ...base, verified: null })).rejects.toMatchObject({
      kind: 'rejected', message: 'verified cannot be null.',
    })
  })
})

describe('createPersona (mock adapter)', () => {
  it('adds a staff-created persona with the type-derived kind and the default band', async () => {
    const created = await createPersona({
      displayName: 'Open Hearts',
      handle: 'OpenHearts',
      personaType: 'weather-scientific',
      audienceBand: 'mid',
      verified: false,
    })
    expect(created).toMatchObject({ kind: 'org', audienceBand: 'mid', createdByStaff: true })
    expect(SEEDED_PERSONAS.some(persona => persona.id === created.id)).toBe(true)
  })

  it('refuses an unknown type, a bad handle and a non-image avatar with the 400 sentence', async () => {
    const body = { displayName: 'N', handle: 'ok', personaType: 'citizen', audienceBand: 'nano', verified: false } as const
    await expect(createPersona({ ...body, personaType: 'wizard' as never })).rejects.toMatchObject({ kind: 'rejected' })
    await expect(createPersona({ ...body, handle: 'no good' })).rejects.toMatchObject({ kind: 'rejected' })
    await expect(createPersona({ ...body, avatarMediaId: 'mock-media-canned-video' }))
      .rejects.toMatchObject({ kind: 'rejected', message: expect.stringContaining('image') })
  })

  it('409s a case-insensitive duplicate with the exact contract text', async () => {
    const body = { displayName: 'N', handle: 'Dup_1', personaType: 'citizen', audienceBand: 'nano', verified: false } as const
    await createPersona(body)
    await expect(createPersona({ ...body, handle: 'dUP_1' })).rejects.toMatchObject({
      kind: 'conflict',
      message: '@dUP_1 is already used in this exercise.',
    })
  })
})
