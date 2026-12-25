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

// Vitest stubs CSS imports to nothing, so only the paths come from the glob.
const CONTENT_CSS: [string, string][] = Object.keys(
  import.meta.glob('../{layout,masthead,modules}/**/*.css'),
).map(path => [path, readSrcFile(`features/portal/${path.replace('../', '')}`)])

const ALERT_KEYED = /usePortalWorldState|useAlerts|useActiveAlerts|world-?state|portal-world/i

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

  it('no layout, masthead or module source or stylesheet is keyed to the alert state', () => {
    expect(CONTENT.length).toBeGreaterThan(0)
    expect(CONTENT_CSS.length).toBeGreaterThan(0)
    for (const [path, source] of [...CONTENT, ...CONTENT_CSS]) {
      expect(source.length, path).toBeGreaterThan(0)
      expect(code(source), path).not.toMatch(ALERT_KEYED)
    }
  })

  it('the stylesheet rule is not vacuous (D2-004)', () => {
    expect('[data-world-state="emergency"] .card {}').toMatch(ALERT_KEYED)
    expect('.card { color: var(--pulse-portal-world-rule) }').toMatch(ALERT_KEYED)
  })
})

describe('worldState.module.css (story 13)', () => {
  it('transitions colours only, briefly, and never animates', () => {
    expect(mood).not.toMatch(/animation|@keyframes/)
    const [, declared = ''] = /transition:\s*([^;]+);/.exec(mood) ?? []
    for (const part of declared.split(',')) {
      expect(part.trim()).toBe('background-color 240ms ease')
    }
  })

  it('turns the transition off under reduced motion, for every transitioned selector', () => {
    const reduced = mood.slice(mood.indexOf('@media (prefers-reduced-motion: reduce)'))
    expect(reduced).toMatch(/\.frame,\s*\.frame > \*\s*\{/)
    expect(reduced).toMatch(/transition:\s*none/)
  })

  it('keys nothing on a tag position', () => {
    expect(mood).not.toMatch(/>\s*(header|main)\b/)
  })

  it('draws no generated text, and reaches nothing outside the frame (chrome untouched)', () => {
    expect(mood).not.toMatch(/content:|::before|::after|:global|position:|z-index/)
    const selectors = [...mood.matchAll(/(?:^|[{}])\s*([^{}@]+?)\s*\{/g)]
      .flatMap(match => (match[1] ?? '').split(','))
    expect(selectors.length).toBeGreaterThan(0)
    for (const selector of selectors) expect(selector.trim()).toMatch(/^\.(frame|rule)\b/)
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
