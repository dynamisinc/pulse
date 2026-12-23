/**
 * Static rules over story 10's folder: two worlds (no COBRA / MUI), Social only through
 * its barrel, no portal fetch or wall clock, the fixed footprint, reduced motion and
 * 44 px targets. jsdom does no layout, so the footprint is pinned from the stylesheet.
 */
import { describe, expect, it } from 'vitest'
import { readSrcFile } from '@/test/readSource'
import { extractImportSpecifiers, FORBIDDEN_SPECIFIER_PATTERNS } from '@/test/twoWorlds'

const SOURCES = import.meta.glob(
  ['./*.{ts,tsx}', '!./*.test.{ts,tsx}', '!./testUtils.tsx'],
  { query: '?raw', import: 'default', eager: true },
) as Record<string, string>
const CSS = readSrcFile('features/portal/modules/socialStream/SocialStream.module.css')

const files = Object.entries(SOURCES)
const code = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')

describe('social stream: static rules', () => {
  it.each(files)('%s imports no COBRA or MUI, and Social only by its barrel', (_path, source) => {
    for (const specifier of extractImportSpecifiers(source)) {
      for (const pattern of FORBIDDEN_SPECIFIER_PATTERNS) expect(specifier).not.toMatch(pattern)
      expect(specifier).not.toMatch(/^@mui\//)
      expect(specifier).not.toMatch(/features\/social\//)
      expect(specifier).not.toMatch(/core\/services\/api|^axios/)
    }
  })

  it.each(files)('%s reads no wall clock (COR-053)', (_path, source) => {
    expect(code(source)).not.toMatch(
      /\bDate\s*\.\s*now|\bnew\s+Date\s*\(\s*\)|\.toLocale[A-Za-z]*\s*\(/,
    )
  })

  it('gives every slot one fixed height (no layout shift)', () => {
    const slot = CSS.match(/\n\.slot\s*\{([^}]*)\}/)?.[1] ?? ''
    expect(slot).toMatch(/[^-]height:\s*9rem/)
    expect(slot).toMatch(/overflow:\s*hidden/)
  })

  it('fades briefly, and not at all under reduced motion', () => {
    expect(CSS).toMatch(/\.fade\s*\{\s*animation:\s*excerptFade 200ms/)
    expect(CSS).toMatch(/prefers-reduced-motion: reduce\)\s*\{\s*\.fade\s*\{\s*animation:\s*none/)
  })

  it('keeps the button and chips at least 44 px', () => {
    for (const name of ['pause', 'chip']) {
      const rule = CSS.match(new RegExp(`\\n\\.${name}\\s*\\{([^}]*)\\}`))?.[1] ?? ''
      expect(rule).toMatch(/min-height:\s*44px/)
      expect(rule).toMatch(/min-width:\s*44px/)
    }
  })
})
