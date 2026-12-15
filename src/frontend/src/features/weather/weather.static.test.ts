/**
 * Weather story 06 AC "Scope, not leak": the channel frame (index, WeatherChannel, skin, routes,
 * layout) stays in the participant world. No COBRA theme, no MUI component package and no MUI
 * icons; icons stay FontAwesome; no wall-clock reads (COR-053); no raw HTML; stylesheet colours
 * are skin variables with fallbacks only. `components/product` has its own scan, and the repo-wide
 * `twoWorldsSeparation.test.ts` covers the whole feature as text. Fixture lines are built, never
 * written out as imports, for the same reason.
 */
import { describe, expect, it } from 'vitest'
import { readSrcFile } from '@/test/readSource'
import { extractImportSpecifiers, FORBIDDEN_SPECIFIER_PATTERNS } from '@/test/twoWorlds'

const SOURCES = import.meta.glob([
  './*.{ts,tsx}',
  './{skin,routes,layout}/**/*.{ts,tsx}',
  '!./**/*.test.{ts,tsx}',
], { query: '?raw', import: 'default', eager: true }) as Record<string, string>

const files = Object.entries(SOURCES)
const code = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')

describe('weather channel frame: static rules', () => {
  it('covers the frame files', () => {
    expect(files.map(([path]) => path)).toEqual(expect.arrayContaining([
      './index.ts', './WeatherChannel.tsx', './skin/weatherDeskTokens.ts',
      './skin/weatherExtension.ts', './routes/routeTable.ts', './routes/pageSlots.tsx',
      './layout/WeatherMasthead.tsx',
    ]))
  })

  it.each(files)('%s imports no COBRA, no MUI and no MUI icons', (_path, source) => {
    for (const specifier of extractImportSpecifiers(source)) {
      for (const pattern of FORBIDDEN_SPECIFIER_PATTERNS) expect(specifier).not.toMatch(pattern)
      expect(specifier).not.toMatch(/^@mui\//)
    }
  })

  it.each(files)('%s never reads the wall clock or the browser zone (COR-053)', (_path, source) => {
    const body = code(source)
    expect(body).not.toMatch(/\bDate\s*\.\s*now|\bnew\s+Date\b|\.toLocale[A-Za-z]*\s*\(/)
    expect(body).not.toMatch(/Intl\s*\.\s*DateTimeFormat/)
  })

  it.each(files)('%s writes no raw HTML', (_path, source) => {
    expect(code(source)).not.toMatch(/dangerouslySetInnerHTML|innerHTML|outerHTML/)
  })

  it('the layout stylesheet colours are skin or exercise-brand variables only, no MUI classes', () => {
    const css = readSrcFile('features/weather/layout/layout.module.css').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(css).not.toMatch(/\.Mui[A-Z]/)
    const declarations =
      /(?:^|[;{\s])(color|background(?:-color)?|border(?:-[a-z]+)?|outline):\s*([^;]+);/g
    for (const match of css.matchAll(declarations)) {
      const value = match[2] ?? ''
      if (!/#[0-9a-f]{3,8}\b|rgb|hsl/i.test(value)) continue
      expect(value, match[1]).toMatch(/var\(--(?:pulse-skin|pulse-brand|wx)-/)
    }
  })

  it('the stylesheet list matches the CSS Modules the frame imports', () => {
    const imported = files
      .flatMap(([, source]) => extractImportSpecifiers(source))
      .filter(specifier => specifier.endsWith('.module.css'))
      .map(specifier => specifier.split('/').pop())
    expect([...new Set(imported)]).toEqual(['layout.module.css'])
  })
})
