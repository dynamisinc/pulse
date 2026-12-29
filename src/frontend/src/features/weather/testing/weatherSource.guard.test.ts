/**
 * features/weather/testing/weatherSource.guard.test.ts
 * ---------------------------------------------------------------------------
 * Weather conformance scans over production SOURCE (weather-source story 14, #765).
 *
 *  - WX-001 fictional NWS: no real agency name, acronym or absolute URL anywhere in
 *    `features/weather` (mocks, site fixtures and the staff editors included), nor in the default
 *    Weather Desk outlet and skin tokens. Exceptions are listed below with a reason.
 *  - NFR-008: participant weather code draws product / forecast imagery only through
 *    `ProductImagery` (which always reserves the EXERCISE slot). The rule: no media element
 *    (`img`, `picture`, `video`, `source`, `iframe`, `object`, `embed`, `canvas`, svg `image`),
 *    no DOM construction of one, no CSS `url(...)`, and no channels media primitive or player
 *    outside `ProductImagery`. Exceptions are listed below.
 *  - COR-053: participants are never shown the words "scenario time".
 *
 * Comments are stripped with the TypeScript printer (not a regex), so `//` or `/*` inside a
 * string cannot hide code from the scan. `staff/**` is the COBRA world: it is in the WX-001 scan
 * but not the two participant scans.
 */
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { MOCK_OUTLETS } from '@/features/channels/mocks/fixtures'
import { readSrcFile } from '@/test/readSource'
import { weatherDeskTokens } from '../skin/weatherDeskTokens'

/** Keys only (never loaded): the text is read off disk, because Vitest stubs CSS imports. */
const PATHS = Object.keys(import.meta.glob([
  '../**/*.{ts,tsx,css,json}',
  '!../**/*.test.{ts,tsx}',
])).map(path => path.replace(/^\.\.\//, ''))

function stripComments(path: string, source: string): string {
  // JSON has no comments; `$comment` keys are its convention for a developer note.
  if (path.endsWith('.json')) {
    return JSON.stringify(JSON.parse(source), (key, value: unknown) =>
      key === '$comment' ? undefined : value)
  }
  if (path.endsWith('.css')) return source.replace(/\/\*[\s\S]*?\*\//g, '')
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true,
    path.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  return ts.createPrinter({ removeComments: true }).printFile(file)
}

const SOURCES = new Map(PATHS.map(path =>
  [path, stripComments(path, readSrcFile(`features/weather/${path}`))]))

interface Allowed {
  readonly file: string
  /** The exact text removed from that file before it is scanned. */
  readonly text: string
  readonly reason: string
}

const BANNED: readonly RegExp[] = [
  /national\s+weather\s+service/i,
  /noaa/i,
  /weather\.gov/i,
  // Not `\b`: it counts `_` as a word character, so `NWS_ZONE` would slip through.
  ...['NWS', 'WFO', 'SAME', 'VTEC', 'FIPS']
    .map(code => new RegExp(`(?<![A-Za-z0-9])${code}(?![A-Za-z0-9])`)),
  /https?:\/\//i,
]

const FICTION_ALLOWED: readonly Allowed[] = [
  {
    file: 'mocks/weatherSiteMock.ts',
    text: "'http://mock.invalid'",
    reason: 'Dummy base for parsing a relative request URL (RFC 2606 .invalid); never fetched.',
  },
]

const MEDIA_RULES: readonly RegExp[] = [
  /<(img|picture|video|source|iframe|object|embed|canvas|image)\b/,
  /createElement\(\s*['"](img|picture|video|source|iframe|object|embed|canvas)['"]|new\s+Image\b/,
  /\burl\(/,
  /\b(ContentMedia|MediaFigure|MediaViewer|MediaGallery|MediaGrid|VideoPlayer|BroadcastPlayer)\b/,
]

const MEDIA_ALLOWED: readonly Allowed[] = [
  {
    file: 'components/product/ProductImagery.tsx',
    text: 'ContentMedia',
    reason: 'The one sanctioned route: it reserves the watermark and applies the exercise bands.',
  },
  {
    file: 'layout/WeatherMasthead.tsx',
    text: '<img className={styles.logo} src={logo.url}',
    reason: 'The outlet logo in the masthead: brand chrome, not product or forecast imagery.',
  },
]

const SCENARIO_WORDS = /scenario[\s-]+time/i

function scanned(path: string, allowed: readonly Allowed[]): string {
  return allowed
    .filter(entry => entry.file === path)
    .reduce((text, entry) => text.split(entry.text).join(''), SOURCES.get(path) ?? '')
}

function hits(paths: readonly string[], rules: readonly RegExp[], allowed: readonly Allowed[]) {
  return paths.flatMap(path => {
    const text = scanned(path, allowed)
    return rules.filter(rule => rule.test(text)).map(rule => `${path}: ${String(rule)}`)
  })
}

const participant = PATHS.filter(path => !path.startsWith('staff/'))

describe('weather source scans', () => {
  it('reads the whole feature: mocks, site fixtures, stylesheets, contract JSON and staff', () => {
    expect(PATHS).toEqual(expect.arrayContaining([
      'mocks/weatherSiteMock.ts', 'mocks/weatherContentMock.ts', 'contract/site.fixtures.ts',
      'contract/fixtures.ts', 'contract/weatherContract.json', 'skin/weatherDeskTokens.ts',
      'pages/ProductPage.tsx', 'layout/layout.module.css', 'staff/ProductEditor.tsx',
    ]))
    expect(PATHS.filter(path => /\.test\.tsx?$/.test(path))).toEqual([])
    for (const path of PATHS) expect(SOURCES.get(path)?.length, path).toBeGreaterThan(0)
  })

  it('strips comments but keeps strings that look like comments', () => {
    const stripped = stripComments('x.ts', "// NOAA\nconst a = '/* NWS */' /* WFO */\n")
    expect(stripped).toContain("'/* NWS */'")
    expect(stripped).not.toMatch(/NOAA|WFO/)
  })

  it.each([
    'National Weather Service', 'noaa.example', 'Weather.GOV', 'NWS', 'WFO', 'SAME', 'VTEC', 'FIPS',
    'http://a.example', 'HTTPS://a.example', 'NWS_ZONE', 'WFO_KESTREL', 'IS_SAME', 'x_VTEC_y',
    'FIPS_CODE',
  ])('the fiction rules catch %s', sample => {
    expect(BANNED.some(rule => rule.test(sample))).toBe(true)
  })

  it('WX-001: no real agency, acronym or absolute URL in weather source', () => {
    expect(hits(PATHS, BANNED, FICTION_ALLOWED)).toEqual([])
  })

  it('WX-001: the default Weather Desk outlet and skin tokens are fictional', () => {
    const outlet = MOCK_OUTLETS.find(candidate => candidate.channelId === 'weather')
    expect(outlet?.name).toBe('The Weather Desk')
    const text = JSON.stringify([outlet, weatherDeskTokens])
    expect(BANNED.filter(rule => rule.test(text))).toEqual([])
  })

  it('NFR-008: participant imagery goes only through ProductImagery', () => {
    expect(SOURCES.get('layout/WeatherMasthead.tsx')?.match(/<img\b/g)).toHaveLength(1)
    expect(hits(participant, MEDIA_RULES, MEDIA_ALLOWED)).toEqual([])
    expect(SOURCES.get('pages/ProductPage.tsx')).toMatch(/<ProductImagery\b/)
  })

  it('COR-053: participant code never says "scenario time"', () => {
    expect(hits(participant, [SCENARIO_WORDS], [])).toEqual([])
  })

  it('every allow-list entry has a reason and is still needed', () => {
    for (const entry of [...FICTION_ALLOWED, ...MEDIA_ALLOWED]) {
      expect(entry.reason, entry.file).not.toBe('')
      expect(SOURCES.get(entry.file), `${entry.file}: ${entry.text}`).toContain(entry.text)
    }
  })
})
