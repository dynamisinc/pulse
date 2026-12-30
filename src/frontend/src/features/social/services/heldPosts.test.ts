import { expect, it } from 'vitest'
import { heldPosts } from './heldPosts'

it('hands out ids and scenario times only, once per post (XC-002)', () => {
  const post = { id: 'p1', scenarioTime: '2033-09-04T12:00:00Z', text: 'secret', author: 'x' }
  const off = [heldPosts.register(() => [post]), heldPosts.register(() => [post])]
  try {
    expect(heldPosts.getAll()).toEqual([{ id: 'p1', scenarioTime: '2033-09-04T12:00:00Z' }])
  } finally {
    for (const stop of off) stop()
  }
})
