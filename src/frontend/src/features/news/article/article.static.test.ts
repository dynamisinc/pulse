/**
 * Static rules over `features/news/**` for story 04: scenario time only (COR-053), no
 * wall-clock APIs; and the article folder stays participant-world with no reader-visible
 * telemetry vocabulary. Read off disk, so it covers every news story's files.
 *
 * The wall-clock scan is a TRIPWIRE, not a proof: it catches the direct spellings but not
 * aliasing (`const D = Date`) or computed access.
 */
import { describe, expect, it } from 'vitest'

const NEWS_SOURCES = import.meta.glob([
  '../**/*.{ts,tsx}',
  '!../**/*.test.{ts,tsx}',
], { query: '?raw', import: 'default', eager: true }) as Record<string, string>

function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')
}

const WALL_CLOCK: readonly RegExp[] = [
  /\bDate\.now\b/,
  /\bnew\s+Date\b/,
  /\.toLocale\w*\(/,
  /\bperformance\.now\b/,
  /\bIntl\.DateTimeFormat\b/,
  /\bIntl\.RelativeTimeFormat\b/,
  // A bare `Date(` call: after an operator, never inside prose like "Updated Date (optional)".
  /(?:[=(,:?{[+&|!]|\breturn|=>)\s*Date\s*\(/,
  /\.to(Time|Date|UTC|GMT|ISO)String\s*\(/,
  /\.get(UTC)?(Hours|Minutes|Seconds|Day|Date|Month|FullYear)\s*\(/,
]

describe('features/news scenario time (COR-053)', () => {
  it('reads the folder (non-vacuous)', () => {
    expect(Object.keys(NEWS_SOURCES).some(path => path.endsWith('ArticlePage.tsx'))).toBe(true)
  })

  it.each(Object.entries(NEWS_SOURCES))('%s: no wall-clock or locale-time API', (_path, source) => {
    const body = code(source)
    for (const pattern of WALL_CLOCK) expect(body).not.toMatch(pattern)
  })
})

describe('wall-clock guard self-test', () => {
  it.each([
    'const a = Date()',
    'return Date()',
    '`${Date()}`',
    '<p>{Date()}</p>',
    'a + Date()',
    'a ?? Date()',
    'a || Date()',
    '[Date()]',
    'x.toTimeString()',
    'x.toDateString()',
    'x.toUTCString()',
    'x.getHours()',
    'x.getUTCMinutes()',
    'new Intl.RelativeTimeFormat()',
  ])('rejects %s', snippet => {
    expect(WALL_CLOCK.some(pattern => pattern.test(snippet))).toBe(true)
  })
})

describe('wall-clock guard text-safety', () => {
  it('does not trip on ordinary text', () => {
    expect(WALL_CLOCK.some(pattern => pattern.test('<label>Updated Date (optional)</label>'))).toBe(false)
  })
})

describe('article page source', () => {
  const article = Object.entries(NEWS_SOURCES)
    .filter(([path]) => path.includes('/article/') && !/TestUtils|TestSetup/.test(path))

  it.each(article)('%s: imports nothing from the dependencies not on main', (_path, source) => {
    expect(source).not.toMatch(/from '\.\.\/(hero|breaking|revisions|discussion|footer)/)
    expect(source).not.toMatch(/import[^;]*useContentViewTelemetry/)
  })
})
