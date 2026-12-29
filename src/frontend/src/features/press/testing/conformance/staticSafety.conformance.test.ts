/**
 * Story 15 (#751): the text-level tripwires over `features/press/**` and its stylesheets.
 *  - Scenario time (COR-053): no `Date.now`, argument-less `new Date()` or `toLocale*`.
 *  - Mobile: phone-width CSS keeps `min-width: 0` / `overflow-wrap` and forces nothing over
 *    360px. jsdom cannot measure layout: the real 360px check is a BROWSER check.
 *  - Hostile content (NFR-004): no raw-HTML sink; the body renders through `SanitizedBody`.
 * New files are picked up by the globs; a new surface stylesheet joins `LAYOUT_WRAPPING`.
 */
import { describe, expect, it } from 'vitest'
import { readSrcFile } from '@/test/readSource'
import { declarationsFor, wideFixedWidths } from './cssRules'
import {
  findHtmlSinks,
  findWallClockReads,
  staleAllowances,
  type Sources,
  type WallClockAllowance,
} from './sourceRules'

const PRESS = import.meta.glob(
  ['/src/features/press/**/*.{ts,tsx}', '!/src/features/press/**/*.test.{ts,tsx}'],
  { query: '?raw', import: 'default', eager: true },
) as Sources

/** Exemptions: `{ file, rule, reason }`. None today; keep it that way if at all possible. */
const WALL_CLOCK_ALLOWED: readonly WallClockAllowance[] = []

/** Only the NAMES come from the glob (Vitest stubs CSS content); the text is read from disk. */
const STYLESHEETS = Object.keys(import.meta.glob('/src/features/press/**/*.css'))
  .map(file => file.replace(/^\/src\//, ''))

const SHEET = 'features/press/composer/sheet/sheet.module.css'
const PUBLISH = 'features/press/composer/publish/publish.module.css'
const PAGES = 'features/press/shared/press.module.css'
const APPROVAL = 'features/press/approval/approval.module.css'
const REVISE = 'features/press/composer/revise/revise.module.css'

/** The modules that lay out the composer, the confirm sheet, approval, revise and reading. */
const WRAPPING_MODULES = [SHEET, PUBLISH, PAGES, APPROVAL, REVISE]

/** What keeps each LAYOUT element from widening the page. */
const LAYOUT_WRAPPING: ReadonlyArray<readonly [string, string, string]> = [
  [SHEET, '.ground', 'overflow-wrap: anywhere'],
  [SHEET, '.layout', 'grid-template-columns: minmax(0, 1fr)'],
  [SHEET, '.sheetColumn', 'min-width: 0'],
  [PUBLISH, '.panel', 'min-width: 0'],
  [PUBLISH, '.panel', 'overflow-wrap: anywhere'],
  [PAGES, '.ground', 'overflow-wrap: anywhere'],
  [PAGES, '.column', 'min-width: 0'],
  [PAGES, '.paper', 'min-width: 0'],
  [APPROVAL, '.ground', 'min-width: 0'],
  [APPROVAL, '.ground', 'overflow-wrap: anywhere'],
  [APPROVAL, '.returned', 'overflow-wrap: anywhere'],
  [APPROVAL, '.desk', 'overflow-wrap: anywhere'],
  [APPROVAL, '.socialText', 'overflow-wrap: anywhere'],
  [APPROVAL, '.textarea', 'min-width: 0'],
  [REVISE, '.panel', 'min-width: 0'],
  [REVISE, '.panel', 'overflow-wrap: anywhere'],
  [REVISE, '.wording', 'overflow-wrap: anywhere'],
]

describe('scenario time tripwire (COR-053)', () => {
  it.each([
    'const t = Date.now()',
    'const d = new Date()',
    'const d = new Date',
    'const s = Date()',
    'at.toLocaleTimeString()',
    'at.toLocaleDateString("en-US")',
    "new Intl.DateTimeFormat('en-US', { hour: 'numeric' }).format(at)",
    'Intl.DateTimeFormat().format(at)',
    'at.getHours()',
    'at.getMinutes()',
    'at.getDate()',
    'at.getDay()',
    'at.getMonth()',
    'at.getFullYear()',
    'at.toDateString()',
    'at.toTimeString()',
    "new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago' }).format()",
    'zoned.formatToParts()',
    'zoned.format(undefined)',
  ])('catches %s', line => {
    expect(findWallClockReads({ '/src/a.ts': line })).toHaveLength(1)
  })

  it('leaves a given instant and a comment alone', () => {
    const source = 'const d = new Date(iso) // Date.now() is banned\n/* new Date() */'
    expect(findWallClockReads({ '/src/a.ts': source })).toEqual([])
  })

  it.each([
    ['a glob and a URL in strings', "const g = 'a/**/*.ts'; const u = 'x //y'; Date.now() /* e */"],
    ['slashes in JSX text', 'const a = <p>UNCLASSIFIED//EXERCISE {Date.now()}</p>'],
    ['a star in JSX text', 'const a = <p>image/* {Date.now()}</p>\n/* end */'],
    ['a nested template', 'const u = `a ${`//${host}`} ${Date.now()}`'],
    ['a quote inside a regex', 'const q = /[\'"`]/g\n/* new Date() */\nDate.now()'],
  ])('still sees the code after %s', (_name, source) => {
    expect(findWallClockReads({ '/src/a.tsx': source })).toEqual(['/src/a.tsx: wall-clock-now'])
  })

  it.each([
    ['/src/a.ts', 'const a = ('],
    ['/src/a.tsx', 'const a = <p>unclosed'],
    ['/src/a.ts', "const a = 'unterminated\nDate.now()"],
    ['/src/a.ts', '/* never closed\nDate.now()'],
  ])('throws on %s that does not parse, rather than scanning it clean: %s', (file, source) => {
    expect(() => findWallClockReads({ [file]: source })).toThrow(`${file} does not parse`)
    expect(() => findHtmlSinks({ [file]: source })).toThrow(`${file} does not parse`)
  })

  it('drops a comment inside JSX', () => {
    const source = 'const a = <p>{/* Date.now() */}text</p>'
    expect(findWallClockReads({ '/src/a.tsx': source })).toEqual([])
  })

  it('accepts a zoned formatter and the UTC getters', () => {
    const source = "new Intl.DateTimeFormat('en-US', { timeZone: zoneOf(x), hour: 'numeric' })\n"
      + 'at.getUTCHours(); at.getTime()'
    expect(findWallClockReads({ '/src/a.ts': source })).toEqual([])
  })

  it('honours an allowance for its own file and rule only, and reports a stale one', () => {
    const sources = { '/src/a.ts': 'Date.now(); new Date()' }
    const allow: WallClockAllowance[] = [{ file: '/src/a.ts', rule: 'wall-clock-now', reason: 'why' }]
    expect(findWallClockReads(sources, allow))
      .toEqual(['/src/a.ts: argless-date'])
    expect(staleAllowances({ '/src/a.ts': '' }, allow)).toEqual(['/src/a.ts: wall-clock-now'])
  })

  it('features/press/** reads no wall clock', () => {
    expect(Object.keys(PRESS).length).toBeGreaterThan(40)
    expect(findWallClockReads(PRESS, WALL_CLOCK_ALLOWED)).toEqual([])
    expect(staleAllowances(PRESS, WALL_CLOCK_ALLOWED)).toEqual([])
    expect(WALL_CLOCK_ALLOWED.filter(a => a.reason.trim() === '')).toEqual([])
  })
})

describe('no raw-HTML sink (NFR-004)', () => {
  it('catches a sink and leaves a read alone', () => {
    expect(findHtmlSinks({ a: 'el.innerHTML = x' })).toEqual(['a'])
    expect(findHtmlSinks({ a: '<div dangerouslySetInnerHTML={x} />' })).toEqual(['a'])
    for (const sink of ["el['innerHTML'] = x", 'Object.assign(el, { innerHTML: x })',
      'el.setHTMLUnsafe(x)', 'el.innerHTML ||= x', 'el.outerHTML ??= x', 'el.innerHTML += x',
      "el['innerHTML'] ??= x", 'document.writeln(x)']) {
      expect(findHtmlSinks({ a: sink }), sink).toEqual(['a'])
    }
    expect(findHtmlSinks({ a: 'return doc.body.innerHTML; if (el.innerHTML === "") {}' }))
      .toEqual([])
  })

  it('features/press/** writes no markup into the DOM itself', () => {
    // The test-only helpers (`testing/**`) hold the hostile corpus and the rule's own patterns.
    const shipped = Object.fromEntries(
      Object.entries(PRESS).filter(([file]) => !file.includes('/testing/')),
    )
    expect(findHtmlSinks(shipped)).toEqual([])
  })

  // Every page that shows a release body's HTML: the public paper, the approver's review
  // (story 10) and an earlier version (story 11).
  it.each([
    ['release/ReleasePaper.tsx', /<SanitizedBody bodyHtml=\{bodyHtml\}/],
    ['approval/ApprovalReview.tsx', /<SanitizedBody bodyHtml=\{release\.bodyHtml\}/],
    ['composer/revise/PreviousVersions.tsx', /<SanitizedBody bodyHtml=\{version\.bodyHtml\}/],
  ])('%s hands the body to SanitizedBody, and nowhere else', (file, renderer) => {
    const source = PRESS[`/src/features/press/${file}`] ?? ''
    expect(source).toMatch(renderer)
    // One JSX hand-off of a body per file.
    expect(source.match(/=\{(?:\w+\.)?bodyHtml\}/g)).toHaveLength(1)
    // And never as text.
    expect(source).not.toMatch(/>\s*\{(?:\w+\.)?bodyHtml\}/)
  })
})

describe('phone layout, from the CSS (the real 360px check is a browser check)', () => {
  it('the width rule catches a wide declaration and ignores min-width media blocks', () => {
    expect(wideFixedWidths('.a { width: 361px }')).toHaveLength(1)
    expect(wideFixedWidths('.a { min-width: 30rem }')).toHaveLength(1)
    expect(wideFixedWidths('.a { grid-template-columns: 200px 200px }')).toHaveLength(1)
    expect(wideFixedWidths('.a { max-width: 760px; width: 100% }')).toEqual([])
    expect(wideFixedWidths('@media (min-width: 960px) {\n .a { width: 700px }\n}')).toEqual([])
    expect(wideFixedWidths('@media (pointer: coarse) {\n .a { width: 700px }\n}')).toHaveLength(1)
    expect(wideFixedWidths('@media (min-width: 320px) {\n .a { width: 700px }\n}')).toHaveLength(1)
    expect(wideFixedWidths('.a { grid-template-columns: repeat(3, 130px) }')).toHaveLength(1)
    expect(wideFixedWidths('.a { grid-template-columns: repeat(3, minmax(0, 1fr)) }')).toEqual([])
    expect(wideFixedWidths('.a { width: 46ch }')).toHaveLength(1)
    expect(wideFixedWidths('.a { inline-size: 400px }')).toHaveLength(1)
    expect(wideFixedWidths('.a { min-inline-size: 400px }')).toHaveLength(1)
    expect(wideFixedWidths('.a { max-inline-size: 400px }')).toEqual([])
    expect(wideFixedWidths('.a { flex: 0 0 420px }')).toHaveLength(1)
    expect(wideFixedWidths('.a { flex: 1 1 220px }')).toEqual([])
    expect(wideFixedWidths('.a { grid-auto-columns: 400px }')).toHaveLength(1)
    expect(wideFixedWidths('.a { width: 110vw }')).toHaveLength(1)
    expect(wideFixedWidths('.a { width: 100vw }')).toEqual([])
  })

  it('finds every press stylesheet', () => {
    expect(STYLESHEETS).toEqual(expect.arrayContaining(WRAPPING_MODULES))
    expect(STYLESHEETS.length).toBeGreaterThanOrEqual(WRAPPING_MODULES.length)
  })

  it.each(STYLESHEETS)('%s forces nothing wider than 360px', file => {
    const css = readSrcFile(file)
    expect(css.length).toBeGreaterThan(0)
    expect(wideFixedWidths(css)).toEqual([])
  })

  it('reads the declarations of exactly one selector', () => {
    const css = '.a,\n.b { min-width: 0; }\n.a-b { color: red; }\n@media (min-width: 960px) {\n'
      + ' .a { width: 1px; }\n}'
    expect(declarationsFor(css, '.a').trim()).toBe('min-width: 0;')
    expect(declarationsFor(css, '.c')).toBe('')
  })

  it.each(LAYOUT_WRAPPING)('%s %s keeps %s on a phone', (file, selector, declaration) => {
    expect(declarationsFor(readSrcFile(file), selector)).toContain(declaration)
  })
})
