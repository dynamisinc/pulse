/**
 * Weather story 06 AC "Scope, not leak": EVERYTHING under `features/weather` (the frame, and any
 * later `pages/`, `components/site/`, `widget/`, `hooks/` folder) stays in the participant world:
 * no COBRA theme, no MUI component package, no MUI icons (icons stay FontAwesome), no wall-clock
 * reads (COR-053), no raw HTML, and stylesheet colours are skin / exercise-brand variables only.
 *
 * The one folder skipped is `components/product/`: it carries its own, stricter scan
 * (`product.static.test.ts`: same import and clock bans plus text-transform rules), so scanning it
 * here too would only double the work. `staff/**` (story 11 onward) is the COBRA world and is
 * intentionally NOT globbed. The glob is by path, so a new folder is covered with no edit here.
 * Fixture lines are built, never written out as imports, because `twoWorldsSeparation.test.ts`
 * reads this feature as text too.
 */
import { describe, expect, it } from 'vitest'
import { readSrcFile } from '@/test/readSource'
import { extractImportSpecifiers, FORBIDDEN_SPECIFIER_PATTERNS } from '@/test/twoWorlds'

/**
 * The exclusions, as DATA. Widening them silently shrinks every per-file scan below, so the list
 * itself is pinned: adding a folder here is a deliberate edit to this test and its pin.
 */
const EXCLUDED = ['!./components/product/**', '!./staff/**'] as const

const SOURCES = import.meta.glob([
  './**/*.{ts,tsx}',
  '!./**/*.test.{ts,tsx}',
  '!./components/product/**',
  '!./staff/**',
], { query: '?raw', import: 'default', eager: true }) as Record<string, string>

const files = Object.entries(SOURCES)
const code = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')

/** `./layout/X.tsx` + `./layout.module.css` -> `features/weather/layout/layout.module.css`. */
function stylesheetPath(file: string, specifier: string): string {
  const stack = ['features', 'weather', ...file.split('/').slice(1, -1)]
  for (const part of specifier.split('/')) {
    if (part === '..') stack.pop()
    else if (part !== '.') stack.push(part)
  }
  return stack.join('/')
}

const stylesheets = [...new Set(files.flatMap(([file, source]) => extractImportSpecifiers(source)
  .filter(specifier => specifier.endsWith('.module.css'))
  .map(specifier => stylesheetPath(file, specifier))))]

describe('weather feature: static rules', () => {
  it('pins the exclusion list (exactly components/product and staff)', () => {
    expect([...EXCLUDED]).toEqual(['!./components/product/**', '!./staff/**'])
    // The glob in this file is the literal above; keep them equal by reading our own source.
    const own = readSrcFile('features/weather/weather.static.test.ts')
    const globbed = [...own.matchAll(/^ {2}'(!\.\/(?!\*\*\/\*\.test)[^']+)',$/gm)].map(m => m[1])
    expect(globbed).toEqual([...EXCLUDED])
  })

  it('covers the frame files and every sub-folder', () => {
    expect(files.map(([path]) => path)).toEqual(expect.arrayContaining([
      './index.ts', './WeatherChannel.tsx', './skin/weatherDeskTokens.ts',
      './skin/weatherExtension.ts', './routes/routeTable.ts', './routes/pageSlots.tsx',
      './layout/WeatherMasthead.tsx', './layout/WeatherPageShell.tsx', './contract/guards.ts',
    ]))
    expect(files.map(([path]) => path).filter(path => path.startsWith('./components/product')))
      .toEqual([])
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

  it('finds the layout stylesheet', () => {
    expect(stylesheets).toContain('features/weather/layout/layout.module.css')
  })

  it.each(stylesheets)('%s: skin or exercise-brand variable colours, no MUI classes', path => {
    const css = readSrcFile(path).replace(/\/\*[\s\S]*?\*\//g, '')
    expect(css).not.toMatch(/\.Mui[A-Z]/)
    const properties = 'color|background(?:-color)?|border(?:-[a-z]+)?|outline|fill|stroke|box-shadow'
    const declarations = new RegExp(`(?:^|[;{\\s])(${properties}):\\s*([^;]+);`, 'g')
    for (const match of css.matchAll(declarations)) {
      const value = match[2] ?? ''
      if (!/#[0-9a-f]{3,8}\b|rgb|hsl/i.test(value)) continue
      expect(value, match[1]).toMatch(/var\(--(?:pulse-skin|pulse-brand|wx)-/)
    }
  })
})
