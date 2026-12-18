/**
 * Two-worlds and scenario-time gate for the press feature (story 07 AC "No-enterprise-look and
 * two worlds"): no module under `features/press/**` (tests excluded) imports `@/theme/*` (COBRA),
 * a MUI component package or `@mui/icons-material`, and none reads the wall clock or a locale
 * time (`Date.now`, `new Date(`, `toLocale*`). Read off disk with Vite's raw glob, so it covers
 * every press story's files. Non-vacuity: each rule is shown to catch a synthetic offender.
 */
import { describe, expect, it } from 'vitest'

const SOURCES = import.meta.glob(['./**/*.{ts,tsx}', '!./**/*.test.{ts,tsx}'], {
  query: '?raw', import: 'default', eager: true,
}) as Record<string, string>

function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')
}

// `@mui/material/styles` (ThemeProvider / createTheme) is allowed: it is how `OuterThemeRoot`
// gives the
// skin scope an outer theme, and it renders no component.
const BANNED_IMPORT =
  /(?:from\s+|import\s*\(\s*)['"](?:@\/theme(?:\/[^'"]*)?|@mui\/(?!material\/styles['"])[^'"]*)['"]/
const WALL_CLOCK = /\bDate\.now\s*\(|\bnew Date\s*\(|\.toLocale\w*\s*\(/

const bannedImport = (source: string): boolean => BANNED_IMPORT.test(code(source))
const wallClock = (source: string): boolean => WALL_CLOCK.test(code(source))

describe('rules catch what they claim to (non-vacuity)', () => {
  const q = String.fromCharCode(39)
  it('flags COBRA / MUI imports and wall-clock reads', () => {
    expect(bannedImport(`import { B } from ${q}@/theme/styledComponents${q}`)).toBe(true)
    expect(bannedImport(`import { Button } from ${q}@mui/material${q}`)).toBe(true)
    expect(bannedImport(`import { x } from ${q}@/core/clock${q}`)).toBe(false)
    expect(bannedImport(`import { ThemeProvider } from ${q}@mui/material/styles${q}`)).toBe(false)
    expect(wallClock('const t = Date.now()')).toBe(true)
    expect(wallClock('const d = new Date( x )')).toBe(true)
    expect(wallClock('d.toLocaleTimeString()')).toBe(true)
    expect(wallClock('// Date.now() is banned')).toBe(false)
  })
})

describe('features/press/**', () => {
  const files = Object.entries(SOURCES)

  it('scans a real set of files', () => {
    expect(files.length).toBeGreaterThan(20)
  })

  it('never imports COBRA or a MUI package', () => {
    expect(files.filter(([, source]) => bannedImport(source)).map(([name]) => name)).toEqual([])
  })

  it('never reads the wall clock or a locale time', () => {
    expect(files.filter(([, source]) => wallClock(source)).map(([name]) => name)).toEqual([])
  })
})
