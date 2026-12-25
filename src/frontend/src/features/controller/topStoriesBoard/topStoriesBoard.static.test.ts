/**
 * Static guards (exercise-portal story 22): the board is COBRA + FontAwesome only, and its
 * staff-only fields (`featuredRank`, `background`) never reach a participant type or service.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, it, expect } from 'vitest'
import {
  CHANNEL_CONTENT_KEYS,
  CHANNEL_CONTENT_SUMMARY_KEYS,
  CHANNEL_CONTENT_TOMBSTONE_KEYS,
} from '@/features/channels/contract'

const SRC = resolve(process.cwd(), 'src')

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sources(path)
    return /\.tsx?$/.test(name) && !/\.test\.|TestKit|TestUtils/i.test(name) ? [path] : []
  })
}

const read = (path: string) => readFileSync(path, 'utf8')
const imports = (text: string) => [...text.matchAll(/from\s+'([^']+)'/g)].map(match => match[1] ?? '')

describe('the board is a staff surface', () => {
  const files = sources(join(SRC, 'features/controller/topStoriesBoard'))

  it('takes every MUI control from COBRA (only layout `Box` from MUI) and no MUI icons', () => {
    expect(files.length).toBeGreaterThan(3)
    for (const file of files) {
      const text = read(file)
      expect(imports(text).filter(from => from.startsWith('@mui/icons'))).toEqual([])
      const fromMui = [...text.matchAll(/import\s*\{([^}]*)\}\s*from\s*'@mui\/material[^']*'/g)]
        .flatMap(match => (match[1] ?? '').split(',').map(name => name.trim()).filter(Boolean))
      expect(fromMui.filter(name => name !== 'Box')).toEqual([])
      expect(imports(text).filter(from => /\/portal(\/|$)|participant-shell|\/skin/.test(from)))
        .toEqual([])
    }
  })
})

describe('rank and background are staff-only', () => {
  it('are on no participant content type', () => {
    for (const keys of [
      CHANNEL_CONTENT_KEYS,
      CHANNEL_CONTENT_SUMMARY_KEYS,
      CHANNEL_CONTENT_TOMBSTONE_KEYS,
    ]) {
      expect(keys).not.toContain('featuredRank')
      expect(keys).not.toContain('background')
    }
  })

  it('are read by no participant data layer, channel or portal module', () => {
    const participant = ['features/portal', 'features/news', 'features/channels/data']
      .flatMap(dir => sources(join(SRC, dir)))
      // The portal's forbidden-key list and fixtures name them in order to refuse them.
      .filter(file => !/forbiddenKeys|mocks/.test(file))
    for (const file of participant) {
      expect(read(file), file).not.toMatch(/\bfeaturedRank\s*[:?]|\.featuredRank\b|\.background\b/)
      expect(imports(read(file)).filter(from => from.includes('topStoriesBoard'))).toEqual([])
    }
  })
})
