/**
 * features/personaLibrary/castService.test.ts
 * The cast + seed API seam through the REAL mock adapter (persona-management story 02, #54): the
 * contract's rules and EXACT texts (duplicate name, template not in library, unknown field,
 * bare 404, lifecycle and archived-cast seed refusals), the ordered detail, archived last, the
 * add-missing-only seed (skips an existing handle, archived template), and staff copy for 403.
 */
import { AxiosError } from 'axios'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  resetMockExerciseStatus,
  setMockExerciseStatus,
} from '@/core/exerciseContext/exerciseContextResolver'
import { PersonaEditError } from '@/features/controller/personaEdit/personaEditService'
import {
  mockDirectory,
  resetMockPersonaEdits,
} from '@/features/controller/personaEdit/personaEditMock'
import { CAST_MESSAGES, resetMockCasts } from './services/castMock'
import {
  CAST_ERROR_TEXT,
  archiveCast,
  createCast,
  getCast,
  listCasts,
  patchCast,
  restoreCast,
  seedFromCast,
  toCastError,
} from './services/castService'
import { archiveTemplate, createTemplate } from './services/templateService'
import { resetMockTemplates } from './services/templateMock'

beforeEach(() => {
  resetMockTemplates()
  resetMockCasts()
  resetMockPersonaEdits()
  setMockExerciseStatus('build')
})
afterEach(() => {
  resetMockExerciseStatus()
  resetMockPersonaEdits()
})

async function failureOf(promise: Promise<unknown>): Promise<PersonaEditError> {
  try {
    await promise
  } catch (failure) {
    if (failure instanceof PersonaEditError) return failure
    throw failure
  }
  throw new Error('expected a rejection')
}

const newTemplate = (handle: string) => createTemplate({
  displayName: `Template ${handle}`,
  handle,
  personaType: 'citizen',
  voiceNotes: 'Plain spoken.',
})

describe('the contract texts', () => {
  it('pins the refusal sentences verbatim', () => {
    expect(CAST_MESSAGES.nameTaken('Alpha'))
      .toBe('A cast named \'Alpha\' already exists in this organization.')
    expect(CAST_MESSAGES.templateNotInLibrary('t-1'))
      .toBe('Template t-1 is not in this organization\'s library.')
    expect(CAST_MESSAGES.seedLifecycle).toBe(
      'Casts can be seeded while the exercise is in build or staged. Once it is live, add '
      + 'personas one at a time with Create persona.',
    )
    expect(CAST_MESSAGES.seedArchivedCast).toBe('This cast is archived. Restore it before seeding.')
    expect(CAST_MESSAGES.unknownField('x'))
      .toBe('Unknown field \'x\'. Allowed fields: name, description, templateIds.')
  })
})

describe('casts', () => {
  it('lists the seed cast with its member count, then creates one with ordered members', async () => {
    expect((await listCasts()).map(cast => cast.name)).toEqual(['Fairhaven baseline'])
    const a = await newTemplate('cast_a')
    const b = await newTemplate('cast_b')
    const created = await createCast({
      name: 'Drill', description: 'Two voices', templateIds: [b.id, a.id],
    })
    expect(created.memberCount).toBe(2)
    const detail = await getCast(created.id)
    expect(detail.members.map(member => member.handle)).toEqual(['cast_b', 'cast_a'])
  })

  it('refuses a duplicate name case-insensitively, archived included, with the 409 sentence', async () => {
    const [baseline] = await listCasts()
    await archiveCast(baseline?.id ?? '')
    const error = await failureOf(createCast({ name: 'FAIRHAVEN BASELINE' }))
    expect(error.kind).toBe('conflict')
    expect(error.message).toBe(CAST_MESSAGES.nameTaken('FAIRHAVEN BASELINE'))
  })

  it('refuses an unknown template, a repeated one, over 200, and an unknown field (400, in words)', async () => {
    expect((await failureOf(createCast({ name: 'X', templateIds: ['nope'] }))).message)
      .toBe('Template nope is not in this organization\'s library.')
    const a = await newTemplate('dup_a')
    expect((await failureOf(createCast({ name: 'Y', templateIds: [a.id, a.id] }))).message)
      .toContain('more than once')
    const many = Array.from({ length: 201 }, () => a.id)
    expect((await failureOf(createCast({ name: 'Z', templateIds: many }))).message)
      .toBe(CAST_MESSAGES.tooManyMembers)
    const odd = { name: 'W', color: 'red' } as unknown as Parameters<typeof createCast>[0]
    expect((await failureOf(createCast(odd))).message).toContain('Allowed fields: name, description, templateIds')
  })

  it('patches name and replaces membership in the given order; an unknown id is a bare 404', async () => {
    const a = await newTemplate('p_a')
    const b = await newTemplate('p_b')
    const created = await createCast({ name: 'Order', templateIds: [a.id, b.id] })
    await patchCast(created.id, { templateIds: [b.id, a.id] })
    expect((await getCast(created.id)).members.map(member => member.handle)).toEqual(['p_b', 'p_a'])
    const missing = await failureOf(getCast('cast-nope'))
    expect(missing.kind).toBe('notFound')
    expect(missing.message).toBe(CAST_ERROR_TEXT.notFound)
  })

  it('archives last in the list, archive and restore are idempotent', async () => {
    const created = await createCast({ name: 'Zed' })
    const [baseline] = await listCasts()
    await archiveCast(baseline?.id ?? '')
    await archiveCast(baseline?.id ?? '')
    expect((await listCasts()).map(cast => [cast.name, cast.archived])).toEqual([
      ['Zed', false], ['Fairhaven baseline', true],
    ])
    await restoreCast(baseline?.id ?? '')
    await restoreCast(baseline?.id ?? '')
    expect((await listCasts()).every(cast => !cast.archived)).toBe(true)
    expect(created.archived).toBe(false)
  })

  it('maps a 403 to staff copy', () => {
    const forbidden = new AxiosError('no', '403', undefined, null, {
      data: '', status: 403, statusText: 'Forbidden', headers: {},
      config: {} as never,
    })
    expect(toCastError(forbidden).message).toBe(CAST_ERROR_TEXT.forbidden)
    expect(toCastError(forbidden, 'seed').message).toBe(CAST_ERROR_TEXT.seedForbidden)
  })
})

describe('seeding', () => {
  it('creates missing personas in order and skips an existing handle and an archived template', async () => {
    const fresh = await newTemplate('seed_fresh')
    const gone = await newTemplate('seed_gone')
    // A seed-library template whose handle the exercise already has.
    const taken = { id: 'tmpl-fairhavenwater' }
    const cast = await createCast({ name: 'Mixed', templateIds: [fresh.id, gone.id, taken.id] })
    await archiveTemplate(gone.id)
    const before = mockDirectory().length
    const result = await seedFromCast(cast.id, false)
    expect(result.created.map(entry => entry.handle)).toEqual(['seed_fresh'])
    expect(result.skipped).toEqual([
      { templateId: gone.id, handle: 'seed_gone', reason: 'template archived' },
      { templateId: taken.id, handle: expect.stringMatching(/^fairhavenwater$/i), reason: 'already in this exercise' },
    ])
    expect(mockDirectory()).toHaveLength(before + 1)
    expect(mockDirectory().find(persona => persona.handle === 'seed_fresh')?.castable).toBe(false)
  })

  it('re-seeding adds nothing: everything is skipped as already in this exercise', async () => {
    const fresh = await newTemplate('seed_twice')
    const cast = await createCast({ name: 'Twice', templateIds: [fresh.id] })
    await seedFromCast(cast.id, false)
    const again = await seedFromCast(cast.id, false)
    expect(again.created).toEqual([])
    expect(again.skipped.map(entry => entry.reason)).toEqual(['already in this exercise'])
  })

  it('with includeInAiCast the created personas are in the AI cast', async () => {
    const fresh = await newTemplate('seed_ai')
    const cast = await createCast({ name: 'AI', templateIds: [fresh.id] })
    await seedFromCast(cast.id, true)
    expect(mockDirectory().find(persona => persona.handle === 'seed_ai')?.castable).toBe(true)
  })

  it.each(['live', 'paused', 'completed', 'archived'] as const)(
    'refuses in %s with the lifecycle sentence and creates nothing', async status => {
      const fresh = await newTemplate(`seed_${status}`)
      const cast = await createCast({ name: `Refused ${status}`, templateIds: [fresh.id] })
      setMockExerciseStatus(status)
      const before = mockDirectory().length
      const error = await failureOf(seedFromCast(cast.id, false))
      expect(error.message).toBe(CAST_MESSAGES.seedLifecycle)
      expect(mockDirectory()).toHaveLength(before)
    },
  )

  it('allows staged; refuses an archived cast and answers 404 for an unknown one', async () => {
    setMockExerciseStatus('staged')
    const cast = await createCast({ name: 'Staged' })
    await expect(seedFromCast(cast.id, false)).resolves.toEqual({ created: [], skipped: [] })
    await archiveCast(cast.id)
    expect((await failureOf(seedFromCast(cast.id, false))).message)
      .toBe(CAST_MESSAGES.seedArchivedCast)
    const missing = await failureOf(seedFromCast('cast-nope', false))
    expect(missing.kind).toBe('notFound')
    expect(missing.message).toBe(CAST_ERROR_TEXT.seedNotFound)
  })
})
