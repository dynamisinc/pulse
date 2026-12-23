/**
 * Story 11 (#775) static rules over this folder: participant world only, no
 * exercise id on the data path, no wall clock, text rows only, and the CSS.
 */
import { describe, expect, it } from 'vitest'
import { readSrcFile } from '@/test/readSource'
import { extractImportSpecifiers, FORBIDDEN_SPECIFIER_PATTERNS } from '@/test/twoWorlds'
import { listPortalModules } from '../../layout'
import { PressLatestModule } from './PressLatestModule'
import './register'

const SOURCES = import.meta.glob(['./**/*.{ts,tsx}', '!./**/*.test.{ts,tsx}'], {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>

const CSS = readSrcFile('features/portal/modules/pressLatest/PressLatestModule.module.css')
const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')

describe('pressLatest: two worlds, isolation, scenario time', () => {
  it.each(Object.entries(SOURCES))('%s', (_path, source) => {
    for (const specifier of extractImportSpecifiers(source)) {
      for (const pattern of FORBIDDEN_SPECIFIER_PATTERNS) expect(specifier).not.toMatch(pattern)
      expect(specifier).not.toMatch(/^@mui\//)
    }
    // The one permitted use: keying the frame scheduler. Never a request or a cache key here.
    const rest = code(source)
      .replace('const { exerciseId } = useExerciseContext()', '')
      .replace('useExerciseBoundFrames(exerciseId, stream?.scheduleFrame)', '')
    expect(rest).not.toMatch(/exerciseId/i)
    expect(code(source)).not.toMatch(/\bDate\s*\.\s*now|\bnew\s+Date\b|\.toLocale[A-Za-z]*\s*\(/)
    // Letterhead restraint: no picture of any kind.
    expect(code(source)).not.toMatch(/<img\b|<svg\b|ContentMedia|letterhead\./)
  })

  it('registers in the lead region, after Top Stories, from the press channel', () => {
    expect(listPortalModules()).toContainEqual(expect.objectContaining({
      id: 'pressLatest', channelId: 'press', region: 'lead', order: 20, Component: PressLatestModule,
    }))
  })
})

describe('pressLatest: CSS', () => {
  it('is a single column with no fixed width', () => {
    expect(CSS).toMatch(/\.list\s*\{[^}]*flex-direction:\s*column/)
    expect(CSS).toMatch(/\.row\s*\{[^}]*flex-direction:\s*column/)
    expect(CSS).not.toMatch(/\b\d{3,}px\b|grid-template-columns/)
  })

  it('gives each row link a 44 px target', () => {
    expect(CSS).toMatch(/\.link\s*\{[^}]*min-height:\s*44px/)
  })

  it('reads skin variables with fallbacks and never transforms authored text', () => {
    const uses = CSS.match(/var\(--pulse-skin-[a-z-]+[^)]*\)/g) ?? []
    expect(uses.length).toBeGreaterThan(0)
    for (const use of uses) expect(use).toMatch(/var\(--pulse-skin-[a-z-]+,\s*[^)]+\)/)
    expect(code(CSS)).not.toMatch(/text-transform/)
  })
})
