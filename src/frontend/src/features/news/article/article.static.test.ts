/**
 * Static rules over `features/news/**` for story 04: scenario time only (COR-053), no
 * wall-clock APIs; and the article folder stays participant-world with no reader-visible
 * telemetry vocabulary. Read off disk, so it covers every news story's files.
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

describe('article page source', () => {
  const article = Object.entries(NEWS_SOURCES)
    .filter(([path]) => path.includes('/article/') && !/TestUtils|TestSetup/.test(path))

  it.each(article)('%s: imports nothing from the dependencies not on main', (_path, source) => {
    expect(source).not.toMatch(/from '\.\.\/(hero|breaking|revisions|discussion|footer)/)
    expect(source).not.toMatch(/import[^;]*useContentViewTelemetry/)
  })
})
