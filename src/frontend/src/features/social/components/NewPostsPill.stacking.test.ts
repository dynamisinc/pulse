import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(resolve(__dirname, path), 'utf8')
const tiers = (css: string) => [...css.matchAll(/^\s*z-index:\s*(\d+)/gm)].map(m => Number(m[1]))

describe('NewPostsPill stacking', () => {
  it('sits above every tap target of the post card it floats over', () => {
    // On a tie the later element wins, so the card under the pill took the tap and
    // opened its author's profile instead of loading the new posts.
    const [pill] = tiers(read('NewPostsPill.module.css'))
    const card = ['post/PostCard.module.css', 'post/PostHeader.module.css',
      'post/PostMediaSlot.module.css', 'post/PostLinkCard.module.css'].flatMap(f => tiers(read(f)))
    expect(pill).toBeGreaterThan(Math.max(...card))
  })
})
