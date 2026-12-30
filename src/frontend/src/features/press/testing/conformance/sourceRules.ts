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

import ts from 'typescript'
import { FORBIDDEN_SPECIFIER_PATTERNS, extractImportSpecifiers } from '@/test/twoWorlds'

/** `{ '/src/features/x/y.ts': '<source text>' }` */
export type Sources = Readonly<Record<string, string>>

const PRINTER = ts.createPrinter({ removeComments: true })

/**
 * The parser's own syntax errors. `parseDiagnostics` is not in TypeScript's public types, and the
 * public route (`transpileModule`) also emits, which crashes on some real files. So a version
 * that drops the property makes this THROW, never pass.
 */
function syntaxErrorsOf(tree: ts.SourceFile): readonly ts.Diagnostic[] {
  const { parseDiagnostics } = tree as ts.SourceFile & {
    readonly parseDiagnostics?: readonly ts.Diagnostic[]
  }
  if (parseDiagnostics === undefined) {
    throw new Error('codeOf: this TypeScript no longer reports parse diagnostics')
  }
  return parseDiagnostics
}

/**
 * The source with comments removed, so prose that names a banned call does not trip a rule. It is
 * PARSED and printed back by TypeScript, so `//` or `/*` inside a string, template, regex or JSX
 * text stays put. The printer normalises layout and string quotes (to double quotes) and may add
 * `;`, so rules must not depend on the spelling in the file. Throws if the source does not parse:
 * a broken tree would print, and scan, as clean.
 */
export function codeOf(source: string, file = 'fragment.tsx'): string {
  // Anything but `.ts` (a fragment with no extension included) is read as TSX.
  const kind = file.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.TSX
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false, kind)
  const [first] = syntaxErrorsOf(tree)
  if (first !== undefined) {
    throw new Error(
      `${file} does not parse: ${ts.flattenDiagnosticMessageText(first.messageText, ' ')}`,
    )
  }
  return PRINTER.printFile(tree)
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
    extractImportSpecifiers(codeOf(source, file))
      .filter(spec => {
        const resolved = resolveSpecifier(file, spec)
        return banned.some(pattern => pattern.test(resolved))
      })
      .map(spec => `${file}: ${spec}`))
}

/**
 * The `features/` folders only staff mount (the COBRA world), by who mounts them. `weather/staff`
 * is the one staff tree nested in a participant folder. A NEW staff-only folder is added here,
 * with its fixture in `twoWorlds.conformance`. Not listed, because participants mount them or
 * share them: `app-shell`, `channels`, `deviceCheck`, `login`, `personas` and the participant
 * features.
 */
const STAFF_ONLY_FEATURES: readonly string[] = [
  'controller',
  'evaluator',
  'exerciseLifecycleAdmin',
  'home', // the COBRA scaffold landing page; nothing mounts it today
  'liveAi',
  'orgDirectory',
  'participantAdmin', // staff managing the roster, despite the name
  'personaLibrary',
  'planner',
  'readyScenarios',
  'staff',
  'staffAccount',
  'staffPasswordReset',
  'staffShell',
  'weather/staff',
]

/** Relative spellings arrive here already resolved (`resolveSpecifier`). */
function participantRules(staffFeatures: readonly string[]): readonly RegExp[] {
  return [
    ...FORBIDDEN_SPECIFIER_PATTERNS,
    /^@mui\//,
    new RegExp(`^@/features/(${staffFeatures.join('|')})(/|$)`),
  ]
}

/**
 * Participant code: the COBRA theme / staff modules, every staff-only feature folder
 * (`STAFF_ONLY_FEATURES`) and MUI (press is skinned with CSS modules; `twoWorlds.conformance`
 * names its one exemption).
 */
export const PARTICIPANT_BANNED_IMPORTS = participantRules(STAFF_ONLY_FEATURES)

/**
 * The staff "Preview as participant" half, which lives in `staffShell/`: the participant rules,
 * except that it may import its own neighbours there (exact module names). The rest of that
 * folder is COBRA staff chrome.
 */
export const PREVIEW_BANNED_IMPORTS: readonly RegExp[] = [
  ...participantRules(STAFF_ONLY_FEATURES.filter(folder => folder !== 'staffShell')),
  /^@\/features\/staffShell(?!\/preview(Context|Router|Channels)$)(\/|$)/,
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
 * flagged, and need an allowance. `format-now` is a `format()` with no instant, which formats
 * the wall clock whatever zone it names. `local-getter` is every reading in the BROWSER's zone.
 *
 * LIMIT. `timeZone: undefined` and an aliased constructor (`const F = Intl.DateTimeFormat`)
 * pass `intl-no-zone`; a detached method (`const f = fmt.format; f()`) passes `format-now`.
 */
export const WALL_CLOCK_RULES = {
  'wall-clock-now': matches(/\bDate\s*\.\s*now\b/),
  'argless-date': matches(/\bnew\s+Date\b(?!\s*\(\s*[^\s)])/),
  'date-call': matches(/(?<![\w.])(?<!new\s)Date\s*\(\s*\)/),
  'locale-format': matches(/\.\s*toLocale\w*\s*\(/),
  'intl-no-zone': (code: string) =>
    dateTimeFormatArguments(code).some(args => !/\btimeZone\b/.test(args)),
  'format-now': matches(/\.\s*format(?:ToParts)?\s*\(\s*(?:undefined\s*)?\)/),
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
    const code = codeOf(source, file)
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
    .filter(a => !WALL_CLOCK_RULES[a.rule](codeOf(sources[a.file] ?? '', a.file)))
    .map(a => `${a.file}: ${a.rule}`)
}

/**
 * Writing a string into the DOM as markup. Reading `.innerHTML` is not a sink.
 *
 * LIMIT. A text rule over the comment-free source: a computed name (`el[key] = html`) is not
 * seen.
 */
const HTML_SINK = new RegExp([
  /dangerouslySetInnerHTML|insertAdjacentHTML|createContextualFragment|setHTMLUnsafe/,
  /\.(?:inner|outer)HTML\s*(?:\+|\|\||\?\?|&&)?=(?!=)/,
  /\[\s*['"`](?:inner|outer)HTML['"`]\s*\]\s*(?:\+|\|\||\?\?|&&)?=(?!=)/,
  /\b(?:inner|outer)HTML['"]?\s*:/,
  /document\.write(?:ln)?\b|\bsrcdoc\b/,
].map(part => part.source).join('|'), 'i')

export function findHtmlSinks(sources: Sources): string[] {
  return Object.entries(sources)
    .filter(([file, source]) => HTML_SINK.test(codeOf(source, file)))
    .map(([file]) => file)
}
