/**
 * The bounded tag memory behind `useRemovedOnlyHashtags` (exercise-portal story 10).
 */
import { describe, expect, it } from 'vitest'
import { createTagMemory } from './useRemovedOnlyHashtags'

const post = (id: string, text: string) => ({ id, text })

describe('createTagMemory', () => {
  it('keeps the current posts and those carrying a shown tag, and nothing else', () => {
    const memory = createTagMemory()
    memory.update([post('1', '#old'), post('2', '#Shown'), post('3', 'no tags')], [])
    expect(memory.ids()).toEqual(['1', '2'])
    memory.update([post('4', '#new')], ['shown'])
    expect(memory.ids()).toEqual(['2', '4'])
    memory.update([post('4', '#new')], [])
    expect(memory.ids()).toEqual(['4'])
  })
})
