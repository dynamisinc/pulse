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

/** Source with comments removed, so prose that names a banned call does not trip a rule. */
export function codeOf(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')
}

/** A relative specifier as its `@/...` form, so one pattern covers both spellings. */
export function resolveSpecifier(fromFile: string, specifier: string): string {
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

export const WALL_CLOCK_RULES = {
  'wall-clock-now': /\bDate\s*\.\s*now\b/,
  'argless-date': /\bnew\s+Date\b(?!\s*\(\s*[^\s)])/,
  'date-call': /(?<![\w.])(?<!new\s)Date\s*\(\s*\)/,
  'locale-format': /\.\s*toLocale\w*\s*\(/,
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
      .filter(rule => WALL_CLOCK_RULES[rule].test(code))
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
    .filter(a => !WALL_CLOCK_RULES[a.rule].test(codeOf(sources[a.file] ?? '')))
    .map(a => `${a.file}: ${a.rule}`)
}

/** Writing a string into the DOM as markup. Reading `.innerHTML` is not a sink. */
const HTML_SINK = new RegExp([
  /dangerouslySetInnerHTML|insertAdjacentHTML|createContextualFragment/,
  /\.(?:inner|outer)HTML\s*\+?=(?!=)/,
  /document\.write\b|\bsrcdoc\b/,
].map(part => part.source).join('|'), 'i')

export function findHtmlSinks(sources: Sources): string[] {
  return Object.entries(sources)
    .filter(([, source]) => HTML_SINK.test(codeOf(source)))
    .map(([file]) => file)
}
