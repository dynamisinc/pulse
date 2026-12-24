/**
 * Story 12 (#776) static rules over this folder: participant world only (no COBRA, no MUI), one
 * summary read (the tile's), no announcer of its own, no styling over the tile.
 */
import { describe, expect, it } from 'vitest'
import { extractImportSpecifiers, FORBIDDEN_SPECIFIER_PATTERNS } from '@/test/twoWorlds'

const SOURCES = import.meta.glob(['./**/*.{ts,tsx,css}', '!./**/*.test.{ts,tsx}'], {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>

const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')

describe('modules/weather: static rules', () => {
  it('covers the folder, with no stylesheet to override the tile\'s skin variables', () => {
    expect(Object.keys(SOURCES).sort()).toEqual(['./WeatherModule.tsx', './index.ts', './register.ts'])
  })

  it.each(Object.entries(SOURCES))('%s', (_path, source) => {
    for (const specifier of extractImportSpecifiers(source)) {
      for (const pattern of FORBIDDEN_SPECIFIER_PATTERNS) expect(specifier).not.toMatch(pattern)
      expect(specifier).not.toMatch(/^@mui\//)
      // Weather only through its public entry.
      expect(specifier).not.toMatch(/features\/weather\//)
    }
    const body = code(source)
    expect(body).not.toMatch(/useWeatherSummary|useQuery|exerciseId/)
    expect(body).not.toMatch(/aria-live|role=|announce|LiveRegion/)
    expect(body).not.toMatch(/style=|className=|size=/)
    expect(body).not.toMatch(/\bDate\s*\.\s*now|\bnew\s+Date\b/)
  })
})
