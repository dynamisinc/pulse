/**
 * Story 02 AC "Skin scope per subtree": the participant world stays out of the COBRA theme.
 * No module under `features/news/**` (tests excluded) imports `@/theme/*`, a MUI component
 * package or `@mui/icons-material`; icons stay FontAwesome. Read off disk through Vite's raw
 * glob, so it covers every news story's files, present and future.
 *
 * Non-vacuity: the scan is shown to catch each spelling in a synthetic source first.
 */
import { describe, expect, it } from 'vitest'

const SOURCES = import.meta.glob([
  './**/*.{ts,tsx}',
  '!./**/*.test.{ts,tsx}',
], { query: '?raw', import: 'default', eager: true }) as Record<string, string>

function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')
}

/** Import / require / dynamic-import specifiers that name a banned module. */
const MODULES = String.raw`(?:@\/theme(?:\/[^'"]*)?|@mui\/(?:material|icons-material|system|joy)[^'"]*)`
const BANNED = new RegExp(String.raw`(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)['"]${MODULES}['"]`)

/**
 * Any import specifier that RESOLVES into `src/theme`: the alias, or a relative path that climbs
 * out of `features/news/<...>` and into `theme/` (`../../theme/x`, `../../../theme/x`).
 * `file` is the glob key (`./a/b.ts`); the relative specifier is resolved against its folder.
 */
function resolvesIntoTheme(file: string, source: string): boolean {
  const specifiers = [...code(source).matchAll(
    /(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)['"]([^'"]+)['"]/g,
  )].map(match => match[1] ?? '')
  // `./a/b.ts` under features/news -> segments below `src`: ['features', 'news', 'a']
  const here = ['features', 'news', ...file.split('/').slice(1, -1)]
  return specifiers.some(specifier => {
    if (/^@\/theme(\/|$)/.test(specifier)) return true
    if (!specifier.startsWith('.')) return false
    const stack = [...here]
    for (const part of specifier.split('/')) {
      if (part === '..') stack.pop()
      else if (part !== '.' && part !== '') stack.push(part)
    }
    return stack[0] === 'theme'
  })
}

/*
 * Fixture lines are BUILT, never written out as import statements: the repo-wide two-worlds
 * gate (`features/staffShell/twoWorldsSeparation.test.ts`) reads every file under
 * `features/news/**` as text, tests included, and a literal COBRA import in a fixture string
 * here would fail it.
 */
const QUOTE = String.fromCharCode(39)
const fromLine = (names: string, specifier: string): string =>
  ['import', names, 'from', `${QUOTE}${specifier}${QUOTE}`].join(' ')
const dynamicLine = (specifier: string): string =>
  ['import', `(${QUOTE}${specifier}${QUOTE})`].join('')

describe('relative imports into src/theme are caught too (L5)', () => {
  it.each([
    ['./containers/x.ts', fromLine('{ t }', '../../../theme/cobraTheme'), true],
    ['./a.ts', fromLine('{ t }', '../../theme/styledComponents'), true],
    ['./a/b/c.ts', dynamicLine('../../../../theme/x'), true],
    ['./a.ts', fromLine('{ t }', '@/theme/x'), true],
    ['./a.ts', fromLine('{ t }', '../channels/x'), false],
    ['./containers/x.ts', fromLine('{ t }', '../masthead'), false],
  ])('%s: %s', (file, line, expected) => {
    expect(resolvesIntoTheme(file, line)).toBe(expected)
  })

  it.each(Object.entries(SOURCES))('%s: no import resolves into src/theme', (path, source) => {
    expect(resolvesIntoTheme(path, source)).toBe(false)
  })
})

describe('features/news is participant-world only (no COBRA, no MUI components)', () => {
  it.each([
    fromLine('{ CobraPrimaryButton }', '@/theme/styledComponents'),
    fromLine('{ cobraTheme }', '@/theme/cobraTheme'),
    fromLine('{ Button }', '@mui/material'),
    fromLine('Icon', '@mui/icons-material/Add'),
    `const x = await ${dynamicLine('@/theme/cobraTheme')}`,
  ])('the scan catches: %s', line => {
    expect(code(line)).toMatch(BANNED)
  })

  it('reads the folder (non-vacuous)', () => {
    const paths = Object.keys(SOURCES)
    expect(paths.some(path => path.endsWith('/NewsChannel.tsx'))).toBe(true)
    expect(paths.some(path => path.endsWith('/containers/ArticleContainer.tsx'))).toBe(true)
    expect(paths.some(path => path.endsWith('/article/ArticlePage.tsx'))).toBe(true)
  })

  it.each(Object.entries(SOURCES))('%s: no COBRA theme, no MUI package import', (_path, source) => {
    expect(code(source)).not.toMatch(BANNED)
  })
})
