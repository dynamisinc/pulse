/**
 * features/press/testing/conformance/sourceRules.ts
 * ---------------------------------------------------------------------------
 * TEST-ONLY (press-room story 15, #751). Pure static rules over source TEXT: which modules may
 * import which (two worlds), wall-clock reads (COR-053) and raw-HTML sinks (NFR-004).
 *
 * LIFT TARGET: channels-foundation 20 (`channelConformance()`, not built yet). Nothing here knows
 * about press; the caller passes the sources (an `import.meta.glob` with root-absolute keys,
 * `/src/...`) and the rules. Every finder returns `file: detail` strings, so a failure names
 * the file. Never import from app code.
 */

import { FORBIDDEN_SPECIFIER_PATTERNS, extractImportSpecifiers } from '@/test/twoWorlds'

/** `{ '/src/features/x/y.ts': '<source text>' }` */
export type Sources = Readonly<Record<string, string>>

/**
 * A string, template or regex literal (kept, group 1), else a block or line comment (dropped).
 * A regex literal is recognised by what precedes its `/`, so a quote or backtick inside one
 * does not open a "string".
 */
const LITERALS = [
  /'(?:\\.|[^'\\\n])*'/,
  /"(?:\\.|[^"\\\n])*"/,
  /`(?:\\.|[^`\\])*`/,
  /(?<=(?:[=(,:[{!&|?;]|=>|\breturn)\s*)\/(?![*/])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/[\\\n])+\//,
]
const COMMENT = /\/\*[\s\S]*?\*\/|\/\/.*$/
// Built by concatenation: a template literal here would hold backticks this rule cannot nest.
const LITERAL_OR_COMMENT = new RegExp(
  '(' + LITERALS.map(part => part.source).join('|') + ')|' + COMMENT.source,
  'gm',
)

/**
 * Source with comments removed, so prose that names a banned call does not trip a rule. Literals
 * are kept whole: the `**` of a glob pattern is not a comment.
 */
export function codeOf(source: string): string {
  return source.replace(LITERAL_OR_COMMENT, (_all, literal: string | undefined) => literal ?? '')
}

/** A relative specifier as its `@/...` form, so one pattern covers both spellings. */
export function resolveSpecifier(fromFile: string, specifier: string): string {
  // A root-absolute specifier (globs, Vite) is the alias spelled another way.
  if (specifier.startsWith('/src/')) return specifier.replace(/^\/src\//, '@/')
  if (!specifier.startsWith('.')) return specifier
  const parts = fromFile.split('/').slice(0, -1)
  for (const step of specifier.split('/')) {
    if (step === '..') parts.pop()
    else if (step !== '.' && step !== '') parts.push(step)
  }
  return parts.join('/').replace(/^\/src\//, '@/')
}

export function findImports(sources: Sources, banned: readonly RegExp[]): string[] {
  return Object.entries(sources).flatMap(([file, source]) =>
    extractImportSpecifiers(codeOf(source))
      .filter(spec => {
        const resolved = resolveSpecifier(file, spec)
        return banned.some(pattern => pattern.test(resolved))
      })
      .map(spec => `${file}: ${spec}`))
}

/** Participant code: the COBRA theme / staff modules, and MUI icons. */
export const PARTICIPANT_BANNED_IMPORTS: readonly RegExp[] = [
  ...FORBIDDEN_SPECIFIER_PATTERNS,
  /^@mui\/icons-material/,
]

/**
 * A staff editor of a channel: it may read that channel's `contract`, never its participant UI,
 * a participant skin, the participant shell or a participant CSS module.
 */
export function staffBannedImports(channel: string): readonly RegExp[] {
  return [
    new RegExp(`^@/features/${channel}(?!/contract(/|$))(/|$)`),
    /^@\/features\/channels\/skin(\/|$)/,
    /^@\/features\/participant-shell(\/|$)/,
    /wire-?room/i,
    /\.module\.css(\?.*)?$/,
    /^@mui\/icons-material/,
  ]
}

/** The argument text of every `Intl.DateTimeFormat(...)` call (parentheses balanced). */
function dateTimeFormatArguments(code: string): string[] {
  return Array.from(code.matchAll(/\bIntl\s*\.\s*DateTimeFormat\s*\(/g), call => {
    const start = call.index + call[0].length
    let depth = 1
    let end = start
    while (end < code.length && depth > 0) {
      if (code[end] === '(') depth += 1
      else if (code[end] === ')') depth -= 1
      end += 1
    }
    return code.slice(start, end - 1)
  })
}

const matches = (pattern: RegExp) => (code: string): boolean => pattern.test(code)

/**
 * `intl-no-zone` wants `timeZone` written in the call itself: options built elsewhere are
 * flagged, and need an allowance. `local-getter` is every reading in the BROWSER's zone.
 */
export const WALL_CLOCK_RULES = {
  'wall-clock-now': matches(/\bDate\s*\.\s*now\b/),
  'argless-date': matches(/\bnew\s+Date\b(?!\s*\(\s*[^\s)])/),
  'date-call': matches(/(?<![\w.])(?<!new\s)Date\s*\(\s*\)/),
  'locale-format': matches(/\.\s*toLocale\w*\s*\(/),
  'intl-no-zone': (code: string) =>
    dateTimeFormatArguments(code).some(args => !/\btimeZone\b/.test(args)),
  'local-getter': matches(
    /\.\s*(?:get(?:Hours|Minutes|Date|Day|Month|FullYear)|to(?:Date|Time)String)\s*\(/,
  ),
} as const

export type WallClockRule = keyof typeof WALL_CLOCK_RULES

/** One permitted use. `reason` is required: an exemption nobody can explain is a defect. */
export interface WallClockAllowance {
  readonly file: string
  readonly rule: WallClockRule
  readonly reason: string
}

export function findWallClockReads(
  sources: Sources,
  allowed: readonly WallClockAllowance[] = [],
): string[] {
  return Object.entries(sources).flatMap(([file, source]) => {
    const code = codeOf(source)
    return (Object.keys(WALL_CLOCK_RULES) as WallClockRule[])
      .filter(rule => WALL_CLOCK_RULES[rule](code))
      .filter(rule => !allowed.some(a => a.file === file && a.rule === rule))
      .map(rule => `${file}: ${rule}`)
  })
}

/** Allow-list entries that no longer match anything (they would hide the next offender). */
export function staleAllowances(
  sources: Sources,
  allowed: readonly WallClockAllowance[],
): string[] {
  return allowed
    .filter(a => !WALL_CLOCK_RULES[a.rule](codeOf(sources[a.file] ?? '')))
    .map(a => `${a.file}: ${a.rule}`)
}

/**
 * Writing a string into the DOM as markup. Reading `.innerHTML` is not a sink.
 *
 * LIMIT. A text rule, run after `codeOf` strips comments by pattern, not by parsing: it guesses
 * where a regex literal starts and does not know JSX text, so a quote or `/*` there can mislead
 * it. A computed name (`el[key] = html`) is not seen.
 */
const HTML_SINK = new RegExp([
  /dangerouslySetInnerHTML|insertAdjacentHTML|createContextualFragment|setHTMLUnsafe/,
  /\.(?:inner|outer)HTML\s*\+?=(?!=)/,
  /\[\s*['"`](?:inner|outer)HTML['"`]\s*\]\s*\+?=(?!=)/,
  /\b(?:inner|outer)HTML['"]?\s*:/,
  /document\.write\b|\bsrcdoc\b/,
].map(part => part.source).join('|'), 'i')

export function findHtmlSinks(sources: Sources): string[] {
  return Object.entries(sources)
    .filter(([, source]) => HTML_SINK.test(codeOf(source)))
    .map(([file]) => file)
}
