/**
 * Static rules over `portal/alerts` (stories 13 + 14). CSS is stubbed under Vitest, so the
 * stylesheets are read off disk.
 */
import { describe, expect, it } from 'vitest'
import { readSrcFile } from '@/test/readSource'
import { extractImportSpecifiers, FORBIDDEN_SPECIFIER_PATTERNS } from '@/test/twoWorlds'

const sources = (files: Record<string, unknown>) =>
  Object.entries(files as Record<string, string>)

const OWN = sources(import.meta.glob(['./*.{ts,tsx}', '!./*.test.{ts,tsx}'], {
  query: '?raw', import: 'default', eager: true,
}))

const CONTENT = sources(import.meta.glob(
  ['../{layout,masthead,modules}/**/*.{ts,tsx}', '!../**/*.test.{ts,tsx}'],
  { query: '?raw', import: 'default', eager: true },
))

/** Strips comments so prose and CSS notes are ignored. */
const code = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')

const mood = code(readSrcFile('features/portal/alerts/worldState.module.css'))
const entry = code(readSrcFile('features/portal/alerts/AlertsEntry.module.css'))

describe('portal alerts: two worlds and scenario time', () => {
  it.each(OWN)('%s: no staff theme, no MUI, no wall clock', (_path, source) => {
    for (const specifier of extractImportSpecifiers(source)) {
      for (const pattern of FORBIDDEN_SPECIFIER_PATTERNS) expect(specifier).not.toMatch(pattern)
      expect(specifier).not.toMatch(/^@mui\//)
    }
    expect(code(source)).not.toMatch(/Date\.now|new Date\(|toLocale/)
  })

  it('no layout, masthead or module source is keyed to the alert state (D2-004)', () => {
    expect(CONTENT.length).toBeGreaterThan(0)
    for (const [path, source] of CONTENT) {
      expect(code(source), path).not.toMatch(/usePortalWorldState|useAlerts|world-?state/i)
    }
  })
})

describe('worldState.module.css (story 13)', () => {
  it('transitions colours only, briefly, and never animates', () => {
    expect(mood).not.toMatch(/animation|@keyframes/)
    const [, declared = ''] = /transition:\s*([^;]+);/.exec(mood) ?? []
    for (const part of declared.split(',')) {
      expect(part.trim()).toMatch(/^(background-color|border-bottom-color) 240ms ease$/)
    }
  })

  it('turns the transition off under reduced motion, for every transitioned selector', () => {
    const reduced = mood.slice(mood.indexOf('@media (prefers-reduced-motion: reduce)'))
    for (const selector of ['.frame,', '.frame > header', '.frame > main']) {
      expect(reduced).toContain(selector)
    }
    expect(reduced).toMatch(/transition:\s*none/)
  })

  it('draws no generated text, and reaches nothing outside the frame (chrome untouched)', () => {
    expect(mood).not.toMatch(/content:|::before|::after|:global|position:|z-index/)
    const selectors = [...mood.matchAll(/(?:^|[{}])\s*([^{}@]+?)\s*\{/g)]
      .flatMap(match => (match[1] ?? '').split(','))
    expect(selectors.length).toBeGreaterThan(0)
    for (const selector of selectors) expect(selector.trim()).toMatch(/^\.frame\b/)
  })
})

describe('AlertsEntry.module.css (story 14)', () => {
  it('is at least 44 px on coarse pointers and has a visible focus ring', () => {
    const coarse = entry.slice(entry.indexOf('@media (pointer: coarse)'))
    expect(coarse).toMatch(/min-height:\s*44px/)
    expect(coarse).toMatch(/min-width:\s*44px/)
    expect(entry).toMatch(/\.entry:focus-visible\s*\{[^}]*outline:\s*3px solid currentcolor/)
  })

  it('takes its colour from the masthead slot, never a raw literal', () => {
    expect(entry).toMatch(/color:\s*inherit/)
    expect(entry).not.toMatch(/#[0-9a-fA-F]{3,6}\b/)
  })
})
