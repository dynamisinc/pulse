/**
 * The mock build's notes (evaluator-tools story 02): seeded note rows, and a mock POST that the
 * next timeline read returns, so a dev build works end to end.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/core/services/api'
import { createNote, NOTES_URL } from './notesService'
import { noteMockAdapter, resetMockNotes } from './timelineMock'
import { fetchTimeline } from './timelineService'

vi.mock('@/core/config/mockData', () => ({ USE_MOCK_DATA: true }))

const read = async () => (
  await fetchTimeline({ channel: [], origin: [], includeNoise: true })
).items

afterEach(resetMockNotes)

describe('mock notes', () => {
  it('seeds a post note and a moment note by different authors', async () => {
    const notes = (await read()).filter(item => item.kind === 'note')
    expect(notes.map(item => item.note?.anchor?.kind).sort()).toEqual(['moment', 'post'])
    expect(new Set(notes.map(item => item.actorName)).size).toBe(2)
    expect(new Set(notes.map(item => item.note?.category)).size).toBe(2)
  })

  it('returns a posted note on the next read, newest', async () => {
    const id = await createNote({
      category: 'strength',
      body: ' Fast reply ',
      anchorKind: 'post',
      anchorPostId: 'post:mock-noise',
    })
    const [newest] = await read()
    expect(newest?.id).toBe(id)
    expect(newest?.text).toBe('Fast reply')
    expect(newest?.note?.anchor?.postId).toBe('post:mock-noise')
  })

  it('answers 201 with the new timeline row, in the server shape', async () => {
    const { status, data } = await api.post(
      NOTES_URL,
      { category: 'observation', body: 'Now', anchorKind: 'moment' },
      { adapter: noteMockAdapter },
    )
    expect(status).toBe(201)
    expect(data).toMatchObject({
      kind: 'note',
      channel: 'system',
      origin: 'evaluator',
      text: 'Now',
      personaHandle: null,
      actingHumanName: null,
      mediaCount: null,
      flags: { setup: false, preStart: false },
      note: {
        category: 'observation',
        anchor: { kind: 'moment', postId: null, postAuthorHandle: null, postExcerpt: null },
      },
    })
    expect(data.id).toBe(`note:${data.target.id}`)
  })

  it('shows notes under the system channel and search, and hides them under any origin', async () => {
    const query = { channel: [], origin: [], includeNoise: false } as const
    const notes = async (overrides: object) => (
      await fetchTimeline({ ...query, ...overrides })
    ).items.filter(item => item.kind === 'note').length
    expect(await notes({})).toBe(2)
    expect(await notes({ channel: ['system'] })).toBe(2)
    expect(await notes({ q: 'ortiz' })).toBe(1)
    expect(await notes({ q: 'one message' })).toBe(1)
    expect(await notes({ origin: ['participant', 'persona', 'inject', 'engine', 'noise'] })).toBe(0)
  })

  it('answers 404 for a post it does not have', async () => {
    await expect(createNote({
      category: 'strength', body: 'x', anchorKind: 'post', anchorPostId: 'nope',
    })).rejects.toMatchObject({ response: { status: 404 } })
  })
})
