/**
 * features/controller/services/personaHistoryService.test.ts
 * Persona backdated history (story 04, #56): the service seam through the MOCK backend, which
 * must implement the server's rules - lifecycle (build / staged only), archived persona, the
 * "before the limit" time rule with the item index, all-or-nothing, setup-content listing,
 * deterministic generation spread, the 503 text - plus the verbatim refusal texts.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resetExerciseClock, setExerciseClock } from '@/core/clock'
import {
  resetMockExerciseStatus,
  setMockExerciseStatus,
} from '@/core/exerciseContext/exerciseContextResolver'
import { getEmittedTelemetryEvents, resetTelemetryBuffer } from '@/core/telemetry'
import { resetMockPersonaEdits, updateMockPersona } from '@/features/controller/personaEdit/personaEditMock'
import { PersonaEditError } from '@/features/controller/personaEdit/personaEditService'
import { SEEDED_PERSONAS, type StaffPersona } from '@/features/personas'
import { postStore } from '@/features/social/services/postStore'
import {
  addPersonaHistory,
  deletePersonaHistoryPost,
  GENERATE_TIMEOUT_MS,
  generatePersonaHistory,
  listPersonaHistory,
  PERSONA_HISTORY_TEXT,
  type HistoryContext,
} from './personaHistoryService'
import {
  resetMockPersonaHistory,
  setMockHistoryGeneration,
  setMockHistoryGenerationFailure,
} from './personaHistoryMock'

const PERSONA = 'persona-tbrandt41'
const NOW = new Date('2033-09-04T15:00:00.000Z')
const CONTEXT: HistoryContext = {
  exerciseId: 'ex-mock-0001',
  timeZone: 'America/New_York',
  actingHumanId: 'human-test',
}

beforeEach(() => {
  setExerciseClock({ scenarioNow: () => NOW })
  setMockExerciseStatus('build')
  postStore.resetForTests()
  resetMockPersonaHistory()
  resetMockPersonaEdits()
  resetTelemetryBuffer()
})
afterEach(() => {
  resetExerciseClock()
  resetMockExerciseStatus()
  resetMockPersonaHistory()
  resetMockPersonaEdits()
  postStore.resetForTests()
})

async function failure(run: () => Promise<unknown>): Promise<PersonaEditError> {
  try {
    await run()
  } catch (error) {
    if (error instanceof PersonaEditError) return error
    throw error
  }
  throw new Error('expected the call to fail')
}

describe('refusal texts (verbatim)', () => {
  it('pins the server sentences', () => {
    expect(PERSONA_HISTORY_TEXT.lifecycle)
      .toBe('Backdated history can be added while the exercise is in build or staged.')
    expect(PERSONA_HISTORY_TEXT.archived)
      .toBe('This persona is archived. Restore it before adding history.')
    expect(PERSONA_HISTORY_TEXT.noProvider).toBe('AI generation isn\'t set up for this environment.')
    expect(PERSONA_HISTORY_TEXT.timeNotBefore(2, '2033-09-04 11:00'))
      .toBe('Item 2: the time must be before 2033-09-04 11:00 (scenario time).')
  })
})

describe('add history (mock rules)', () => {
  it('adds in build and in staged, newest first in the list, as setup posts of that persona', async () => {
    const created = await addPersonaHistory(PERSONA, [
      { text: 'Older post', scenarioTime: '2033-08-10T14:00:00.000Z' },
      { text: 'Newer post', scenarioTime: '2033-08-20T09:30:00.000Z' },
    ], CONTEXT)
    expect(created).toHaveLength(2)

    setMockExerciseStatus('staged')
    await addPersonaHistory(PERSONA, [{ text: 'Staged post', scenarioTime: '2033-08-25T09:30:00.000Z' }], CONTEXT)

    const list = await listPersonaHistory(PERSONA)
    expect(list.map(post => post.text)).toEqual(['Staged post', 'Newer post', 'Older post'])
    // They are in the participant post store at the backdated instant (the profile reads them).
    const stored = postStore.getPosts().find(post => post.id === created[0]?.id)
    expect(stored?.scenarioTime).toBe('2033-08-10T14:00:00.000Z')
    expect(stored?.authorPersonaId).toBe(PERSONA)
    // The server emits one XC-004 `post` event per created post, at the backdated scenario time.
    const posts = getEmittedTelemetryEvents().filter(event => event.eventType === 'post')
    expect(posts.map(event => event.scenarioTime).sort()).toEqual([
      '2033-08-10T14:00:00.000Z', '2033-08-20T09:30:00.000Z', '2033-08-25T09:30:00.000Z',
    ])
  })

  it('refuses outside build / staged with the lifecycle sentence and writes nothing', async () => {
    for (const status of ['live', 'paused', 'completed', 'archived'] as const) {
      setMockExerciseStatus(status)
      const error = await failure(() => addPersonaHistory(
        PERSONA, [{ text: 'x', scenarioTime: '2033-08-10T14:00:00.000Z' }], CONTEXT))
      expect(error.status).toBe(409)
      expect(error.message).toBe(PERSONA_HISTORY_TEXT.lifecycle)
    }
    expect(await listPersonaHistory(PERSONA)).toEqual([])
  })

  it('refuses an archived persona with its own sentence', async () => {
    const persona = SEEDED_PERSONAS.find(p => p.id === PERSONA) as StaffPersona
    updateMockPersona({ ...persona, archived: true })
    const error = await failure(() => addPersonaHistory(
      PERSONA, [{ text: 'x', scenarioTime: '2033-08-10T14:00:00.000Z' }], CONTEXT))
    expect(error.status).toBe(409)
    expect(error.message).toBe(PERSONA_HISTORY_TEXT.archived)
  })

  it('answers an unknown persona with a bare 404', async () => {
    const error = await failure(() => addPersonaHistory(
      'persona-nobody', [{ text: 'x', scenarioTime: '2033-08-10T14:00:00.000Z' }], CONTEXT))
    expect(error.kind).toBe('notFound')
    expect(error.status).toBe(404)
  })

  it('refuses a time not before the limit, naming the item, and the WHOLE request writes nothing', async () => {
    const error = await failure(() => addPersonaHistory(PERSONA, [
      { text: 'fine', scenarioTime: '2033-08-10T14:00:00.000Z' },
      { text: 'too late', scenarioTime: '2033-09-04T15:00:00.000Z' },
    ], CONTEXT))
    expect(error.status).toBe(400)
    expect(error.message).toBe(
      'Item 2: the time must be before 2033-09-04 11:00 (scenario time).',
    )
    expect(await listPersonaHistory(PERSONA)).toEqual([])
    expect(postStore.getPosts().some(post => post.text === 'fine')).toBe(false)
  })

  it('refuses empty text and 51 items', async () => {
    const empty = await failure(() => addPersonaHistory(
      PERSONA, [{ text: '   ', scenarioTime: '2033-08-10T14:00:00.000Z' }], CONTEXT))
    expect(empty.message).toBe('Item 1: the text is required.')
    const many = await failure(() => addPersonaHistory(
      PERSONA,
      Array.from({ length: 51 }, () => ({ text: 'x', scenarioTime: '2033-08-10T14:00:00.000Z' })),
      CONTEXT))
    expect(many.status).toBe(400)
  })

  it('refuses an out-of-range engagement baseline, naming the item', async () => {
    const error = await failure(() => addPersonaHistory(PERSONA, [
      { text: 'ok', scenarioTime: '2033-08-10T14:00:00.000Z', engagementBaseline: { like: 2_000_000 } },
    ], CONTEXT))
    expect(error.status).toBe(400)
    expect(error.message).toMatch(/^Item 1: /)
  })

  it('works in the legacy scheduled state (counts as build)', async () => {
    setMockExerciseStatus('scheduled')
    const added = await addPersonaHistory(
      PERSONA, [{ text: 'sched', scenarioTime: '2033-08-10T14:00:00.000Z' }], CONTEXT)
    expect(added).toHaveLength(1)
  })
})

describe('delete one history post (mock rules)', () => {
  const add = async (persona = PERSONA) => {
    const [post] = await addPersonaHistory(
      persona, [{ text: 'bye', scenarioTime: '2033-08-10T14:00:00.000Z' }], CONTEXT)
    return post?.id ?? ''
  }

  it('removes it from the list and the post store', async () => {
    const id = await add()
    await deletePersonaHistoryPost(PERSONA, id)
    expect(await listPersonaHistory(PERSONA)).toEqual([])
    expect(postStore.getPosts().some(post => post.id === id)).toBe(false)
  })

  it('a post that is not this persona\'s setup post is a 404', async () => {
    const id = await add()
    const other = await failure(() => deletePersonaHistoryPost('persona-fairhavenwater', id))
    expect(other.status).toBe(404)
    const live = postStore.getPosts().find(post => post.id !== id)
    const notSetup = await failure(() => deletePersonaHistoryPost(PERSONA, live?.id ?? 'nope'))
    expect(notSetup.status).toBe(404)
    expect(await listPersonaHistory(PERSONA)).toHaveLength(1)
  })

  it('an archived persona\'s history can still be deleted', async () => {
    const id = await add()
    const persona = SEEDED_PERSONAS.find(p => p.id === PERSONA) as StaffPersona
    updateMockPersona({ ...persona, archived: true })
    await deletePersonaHistoryPost(PERSONA, id)
    expect(await listPersonaHistory(PERSONA)).toEqual([])
  })

  it('a 404 on delete says the post was already removed', async () => {
    const error = await failure(() => deletePersonaHistoryPost(PERSONA, 'nope'))
    expect(error.status).toBe(404)
    expect(error.message).toBe(PERSONA_HISTORY_TEXT.postGone)
  })

  it('is refused with the lifecycle text outside build / staged', async () => {
    const id = await add()
    setMockExerciseStatus('live')
    const error = await failure(() => deletePersonaHistoryPost(PERSONA, id))
    expect(error.status).toBe(409)
    expect(error.message).toBe(PERSONA_HISTORY_TEXT.lifecycle)
  })
})

describe('generate drafts (mock rules)', () => {
  it('returns the requested count, spread over the window, oldest first, a minute+ apart, all before now', async () => {
    const { drafts, note } = await generatePersonaHistory(
      PERSONA, { count: 8, fromDaysAgo: 30, toDaysAgo: 2, brief: 'flood prep' }, CONTEXT)
    expect(note).toBeUndefined()
    expect(drafts).toHaveLength(8)
    const times = drafts.map(draft => Date.parse(draft.scenarioTime))
    expect([...times].sort((a, b) => a - b)).toEqual(times)
    const DAY = 86_400_000
    for (const [index, time] of times.entries()) {
      expect(time).toBeLessThan(NOW.getTime() - 2 * DAY + 1)
      expect(time).toBeGreaterThanOrEqual(NOW.getTime() - 30 * DAY)
      if (index > 0) expect(time - (times[index - 1] ?? 0)).toBeGreaterThan(60_000)
    }
    expect(drafts.every(draft => draft.text.includes('flood prep'))).toBe(true)
  })

  it('is deterministic', async () => {
    const request = { count: 5, fromDaysAgo: 20, toDaysAgo: 1 }
    expect(await generatePersonaHistory(PERSONA, request, CONTEXT))
      .toEqual(await generatePersonaHistory(PERSONA, request, CONTEXT))
  })

  it('saves nothing', async () => {
    await generatePersonaHistory(PERSONA, { count: 3, fromDaysAgo: 10, toDaysAgo: 1 }, CONTEXT)
    expect(await listPersonaHistory(PERSONA)).toEqual([])
  })

  it('answers 503 with the no-provider sentence when no provider is set up', async () => {
    setMockHistoryGeneration(false)
    const error = await failure(() =>
      generatePersonaHistory(PERSONA, { count: 3, fromDaysAgo: 10, toDaysAgo: 1 }, CONTEXT))
    expect(error.message).toBe('AI generation isn\'t set up for this environment.')
    expect(error.status).toBe(503)
  })

  it('shows the server text verbatim when the AI fails (also 503)', async () => {
    setMockHistoryGenerationFailure(true)
    const error = await failure(() =>
      generatePersonaHistory(PERSONA, { count: 3, fromDaysAgo: 10, toDaysAgo: 1 }, CONTEXT))
    expect(error.status).toBe(503)
    expect(error.message).toBe('AI generation failed. Try again in a minute.')
  })

  it('allows the client 120 s', () => {
    expect(GENERATE_TIMEOUT_MS).toBe(120_000)
  })

  it('uses the same lifecycle gate', async () => {
    setMockExerciseStatus('live')
    const error = await failure(() =>
      generatePersonaHistory(PERSONA, { count: 3, fromDaysAgo: 10, toDaysAgo: 1 }, CONTEXT))
    expect(error.message).toBe(PERSONA_HISTORY_TEXT.lifecycle)
  })

  it('refuses a bad window or count', async () => {
    for (const request of [
      { count: 0, fromDaysAgo: 10, toDaysAgo: 1 },
      { count: 21, fromDaysAgo: 10, toDaysAgo: 1 },
      { count: 3, fromDaysAgo: 1, toDaysAgo: 1 },
      { count: 3, fromDaysAgo: 731, toDaysAgo: 1 },
      { count: 3, fromDaysAgo: 10, toDaysAgo: 0 },
    ]) {
      const error = await failure(() => generatePersonaHistory(PERSONA, request, CONTEXT))
      expect(error.status).toBe(400)
    }
  })
})
