/**
 * features/personaLibrary/templateService.test.ts
 * The template API seam through the REAL mock adapter: list / filter archived, create with the
 * contract's EXACT 409 text (case-insensitive, archived included), patch, clone naming
 * (`_copy`, `_copy2`, base cut to <= 30), archive / restore idempotence, an unknown id's bare
 * 404, and the staff copy for 403. The mock texts are pinned verbatim.
 */
import { AxiosError } from 'axios'
import { beforeEach, describe, expect, it } from 'vitest'
import { PersonaEditError } from '@/features/controller/personaEdit/personaEditService'
import { TEMPLATE_MESSAGES, resetMockTemplates } from './services/templateMock'
import {
  TEMPLATE_ERROR_TEXT,
  archiveTemplate,
  cloneTemplate,
  createTemplate,
  listTemplates,
  parseTemplate,
  patchTemplate,
  restoreTemplate,
  toTemplateError,
} from './services/templateService'

beforeEach(() => resetMockTemplates())

const valid = {
  displayName: 'Kestrel Water Authority',
  handle: 'KestrelWater',
  personaType: 'agency',
  voiceNotes: 'Measured and procedural.',
} as const

async function failureOf(promise: Promise<unknown>): Promise<PersonaEditError> {
  try {
    await promise
  } catch (failure) {
    if (failure instanceof PersonaEditError) return failure
    throw failure
  }
  throw new Error('expected a rejection')
}

describe('the contract texts', () => {
  it('pins the 409 text verbatim', () => {
    expect(TEMPLATE_MESSAGES.handleTaken('Kestrel'))
      .toBe('@Kestrel is already used in this organization\'s library.')
  })
})

describe('list / archive filter', () => {
  it('omits archived templates unless asked, and restore brings one back', async () => {
    const before = await listTemplates(false)
    expect(before.length).toBeGreaterThan(3)
    const target = before[0]
    if (target === undefined) throw new Error('no seed')
    const archived = await archiveTemplate(target.id)
    expect(archived.archived).toBe(true)
    expect((await listTemplates(false)).map(t => t.id)).not.toContain(target.id)
    expect((await listTemplates(true)).find(t => t.id === target.id)?.archived).toBe(true)
    // Idempotent.
    expect((await archiveTemplate(target.id)).archived).toBe(true)
    expect((await restoreTemplate(target.id)).archived).toBe(false)
    expect((await restoreTemplate(target.id)).archived).toBe(false)
    expect((await listTemplates(false)).map(t => t.id)).toContain(target.id)
  })
})

describe('create / patch', () => {
  it('creates a template (201 shape) with the type-derived kind', async () => {
    const created = await createTemplate({ ...valid, audienceBand: 'mid', verified: true })
    expect(created).toMatchObject({
      displayName: 'Kestrel Water Authority', handle: 'KestrelWater', kind: 'org',
      personaType: 'agency', audienceBand: 'mid', verified: true, archived: false,
    })
    expect((await listTemplates(false)).map(t => t.id)).toContain(created.id)
  })

  it('refuses a taken handle in ANY case, archived templates included, with the 409 sentence', async () => {
    await createTemplate(valid)
    const taken = await failureOf(createTemplate({ ...valid, handle: 'kestrelwater' }))
    expect(taken.kind).toBe('conflict')
    expect(taken.message).toBe('@kestrelwater is already used in this organization\'s library.')

    const seed = (await listTemplates(false)).find(t => t.handle === 'FairhavenWater')
    if (seed === undefined) throw new Error('no seed')
    await archiveTemplate(seed.id)
    const archivedClash = await failureOf(createTemplate({ ...valid, handle: 'fairhavenwater' }))
    expect(archivedClash.message).toBe('@fairhavenwater is already used in this organization\'s library.')
  })

  it('requires voice notes', async () => {
    const refused = await failureOf(createTemplate({ ...valid, voiceNotes: '   ' }))
    expect(refused.kind).toBe('rejected')
    expect(refused.message).toBe(TEMPLATE_MESSAGES.voiceNotesRequired)
  })

  it('patches only what is named; a patch handle clash is the same 409; null clears the bio', async () => {
    const a = await createTemplate({ ...valid, bio: 'A bio' })
    const b = await createTemplate({ ...valid, handle: 'Other', displayName: 'Other' })
    const updated = await patchTemplate(a.id, { bio: null, displayName: 'Renamed' })
    expect(updated.displayName).toBe('Renamed')
    expect(updated.bio).toBeUndefined()
    expect(updated.handle).toBe('KestrelWater')
    const clash = await failureOf(patchTemplate(b.id, { handle: 'KESTRELWATER' }))
    expect(clash.message).toBe('@KESTRELWATER is already used in this organization\'s library.')
    // Its own handle in another case is fine.
    expect((await patchTemplate(a.id, { handle: 'kestrelwater' })).handle).toBe('kestrelwater')
  })

  it('an unknown id is a 404 with the not-found copy', async () => {
    const missing = await failureOf(patchTemplate('nope', { displayName: 'x' }))
    expect(missing.kind).toBe('notFound')
    expect(missing.message).toBe(TEMPLATE_ERROR_TEXT.notFound)
  })
})

describe('clone', () => {
  it('appends _copy, then _copy2; the copy is active and keeps every field; an archived source is allowed', async () => {
    const source = (await listTemplates(false)).find(t => t.handle === 'FairhavenWater')
    if (source === undefined) throw new Error('no seed')
    const first = await cloneTemplate(source.id)
    expect(first.handle).toBe('FairhavenWater_copy')
    expect(first).toMatchObject({
      displayName: source.displayName, voiceNotes: source.voiceNotes,
      personaType: source.personaType, archived: false,
    })
    expect(first.id).not.toBe(source.id)
    expect((await cloneTemplate(source.id)).handle).toBe('FairhavenWater_copy2')
    await archiveTemplate(source.id)
    expect((await cloneTemplate(source.id)).handle).toBe('FairhavenWater_copy3')
  })

  it('cuts the base so the result stays at most 30 characters', async () => {
    const long = await createTemplate({ ...valid, handle: 'A'.repeat(30) })
    const copy = await cloneTemplate(long.id)
    expect(copy.handle).toHaveLength(30)
    expect(copy.handle.endsWith('_copy')).toBe(true)
    const again = await cloneTemplate(long.id)
    expect(again.handle).toHaveLength(30)
    expect(again.handle.endsWith('_copy2')).toBe(true)
  })
})

describe('error mapping and parsing', () => {
  it('maps a 403 to the library copy', () => {
    const failure = new AxiosError('x', 'ERR_BAD_REQUEST', undefined, null, {
      status: 403, statusText: 'Forbidden', data: '', headers: {},
    } as never)
    const mapped = toTemplateError(failure)
    expect(mapped.kind).toBe('forbidden')
    expect(mapped.message).toBe(TEMPLATE_ERROR_TEXT.forbidden)
  })

  it('parses tolerantly: archivedAt marks archived, nulls are dropped, junk is refused', () => {
    const wire = {
      id: 't1', displayName: 'N', handle: '@h', personaType: 'citizen', verified: false,
      audienceBand: 'nano', voiceNotes: 'v', bio: null, backstory: null, archivedAt: '2026-01-01T00:00:00Z',
    }
    const parsed = parseTemplate(wire)
    expect(parsed).toMatchObject({ handle: 'h', kind: 'human', archived: true })
    expect(parsed).not.toHaveProperty('bio')
    expect(parseTemplate({ ...wire, voiceNotes: undefined })).toBeUndefined()
    expect(parseTemplate({ ...wire, audienceBand: 'huge' })).toBeUndefined()
    expect(parseTemplate('x')).toBeUndefined()
  })
})
