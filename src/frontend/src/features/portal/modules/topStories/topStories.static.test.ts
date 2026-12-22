/**
 * Story 09 (#773) static rules over this folder: participant world only, no
 * exercise id on the data path, no wall clock, and the 320 px / 44 px CSS.
 */
import { describe, expect, it } from 'vitest'
import { readSrcFile } from '@/test/readSource'
import { SHELL_CHROME_BOTTOM_VAR } from '@/features/participant-shell/mountContract'
import { extractImportSpecifiers, FORBIDDEN_SPECIFIER_PATTERNS } from '@/test/twoWorlds'
import { listPortalModules } from '../../layout'
import { TopStoriesModule } from './TopStoriesModule'
import './register'

const SOURCES = import.meta.glob(['./**/*.{ts,tsx}', '!./**/*.test.{ts,tsx}'], {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>

const CSS = readSrcFile('features/portal/modules/topStories/TopStoriesModule.module.css')
const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')

describe('topStories: two worlds, isolation, scenario time', () => {
  it('lifts the pill above the shell bottom banner, by the shell\'s own variable', () => {
    expect(CSS).toContain(`bottom: calc(var(${SHELL_CHROME_BOTTOM_VAR}, 0px) + 16px);`)
  })

  it.each(Object.entries(SOURCES))('%s', (_path, source) => {
    for (const specifier of extractImportSpecifiers(source)) {
      for (const pattern of FORBIDDEN_SPECIFIER_PATTERNS) expect(specifier).not.toMatch(pattern)
      expect(specifier).not.toMatch(/^@mui\//)
    }
    // The one permitted use: keying the frame scheduler. Never a request or a cache key here.
    const allowed = new RegExp([
      /const \{ exerciseId \} = useExerciseContext\(\)/.source,
      /useExerciseBoundFrames\(\s*exerciseId\s*,\s*stream\?\.scheduleFrame\s*\)/.source,
    ].join('|'), 'g')
    const rest = code(source).replace(allowed, '')
    expect(rest).not.toMatch(/exerciseId/i)
    expect(code(source)).not.toMatch(/\bDate\s*\.\s*now|\bnew\s+Date\b|\.toLocale[A-Za-z]*\s*\(/)
  })

  it('registers in the lead region from the news channel', () => {
    expect(listPortalModules()).toContainEqual(expect.objectContaining({
      id: 'topStories', channelId: 'news', region: 'lead', order: 10, Component: TopStoriesModule,
    }))
  })
})

describe('topStories: CSS', () => {
  it('is one column when narrow, with no fixed width', () => {
    expect(CSS).toMatch(/repeat\(auto-fill, minmax\(min\(100%, 15rem\), 1fr\)\)/)
    expect(CSS).not.toMatch(/\b\d{3,}px\b/)
  })

  it('gives the new-stories button a 44 px target and a focus ring', () => {
    expect(CSS).toMatch(/\.newStories\s*\{[^}]*min-height:\s*44px/)
    expect(CSS).toMatch(/\.newStories:focus-visible\s*\{[^}]*outline:/)
  })

  it('reads skin variables with fallbacks and never transforms authored text', () => {
    const uses = CSS.match(/var\(--pulse-skin-[a-z-]+[^)]*\)/g) ?? []
    expect(uses.length).toBeGreaterThan(0)
    for (const use of uses) expect(use).toMatch(/var\(--pulse-skin-[a-z-]+,\s*[^)]+\)/)
    expect(code(CSS)).not.toMatch(/text-transform/)
  })
})
