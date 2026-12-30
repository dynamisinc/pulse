/**
 * The mock build's notes (evaluator-tools story 02): seeded note rows, and a mock POST that the
 * next timeline read returns, so a dev build works end to end.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createNote } from './notesService'
import { resetMockNotes } from './timelineMock'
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

  it('answers 404 for a post it does not have', async () => {
    await expect(createNote({
      category: 'strength', body: 'x', anchorKind: 'post', anchorPostId: 'nope',
    })).rejects.toMatchObject({ response: { status: 404 } })
  })
})
