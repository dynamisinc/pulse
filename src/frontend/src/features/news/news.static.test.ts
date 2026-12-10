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

describe('features/news is participant-world only (no COBRA, no MUI components)', () => {
  it.each([
    "import { CobraPrimaryButton } from '@/theme/styledComponents'",
    "import { cobraTheme } from '@/theme/cobraTheme'",
    "import { Button } from '@mui/material'",
    "import Icon from '@mui/icons-material/Add'",
    "const x = await import('@/theme/cobraTheme')",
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
