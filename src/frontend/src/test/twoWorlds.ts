/**
 * src/test/twoWorlds.ts
 * ---------------------------------------------------------------------------
 * TEST-ONLY helper: the two-worlds import gate's forbidden-specifier list and its
 * specifier parser, extracted verbatim from `features/staffShell/twoWorldsSeparation.test.ts`
 * (the real gate, D7-009 / SHELL-CONTRACT §4) so a narrower check (demo-feedback 25's
 * `theme/cobraTheme.contrast.test.ts`) applies the SAME list instead of a second copy.
 * Pure functions over source text; never import this from non-test code.
 */

/** Specifiers that would mount COBRA/Cadence staff-world chrome on a participant surface. */
export const FORBIDDEN_SPECIFIER_PATTERNS: RegExp[] = [
  /^@\/theme(\/|$)/, // @/theme/cobraTheme, @/theme/styledComponents, @/theme/CobraStyles, ...
  /cobraTheme/i,
  /styledComponents/,
  /CobraStyles/,
  // Bare name (not path-scoped): also catches both the aliased
  // (`@/features/staffShell/staffShellTokens`) and relative (`../staffShellTokens`)
  // import forms — the path-scoped `staffShell/staffShellTokens` pattern missed
  // the relative form. No participant module carries this name, so it can't
  // over-match.
  /staffShellTokens/,
  // Easy-login story 10: `features/participantAdmin/` is the STAFF roster screen
  // (COBRA, join URLs, sign-in credentials) despite its name. Matched as a path
  // SEGMENT, so it catches `@/features/participantAdmin/...` and
  // `../participantAdmin/...` but not `staffShell/participantAdminMocks` or the
  // `ParticipantAdminFlyout` component, which are different, shell-owned modules.
  /(^|\/)participantAdmin(\/|$)/,
  // Weather story 11: `features/weather/staff/` is the controller's editors (COBRA). The weather
  // participant scans skip that folder, so without this a participant file could import it
  // unseen. Matched as a path SEGMENT named exactly `staff` (not `staffShell`).
  /(^|\/)staff(\/|$)/,
]

/**
 * Extract every static `import ... from '<specifier>'`, SIDE-EFFECT-only
 * `import '<specifier>'`, dynamic `import('<specifier>')` (quoted, or a template literal with no
 * interpolation), `require('<specifier>')` and `import.meta.glob(...)` module specifier from a
 * source file's text. A glob yields each of its patterns except the `!` exclusions.
 * Deliberately specifier-only (not a full parse) so it never matches prose in
 * comments that merely *mentions* "COBRA"/"theme" (see e.g. `ShellLayout.tsx`'s
 * own header comment) without an actual import.
 */
export function extractImportSpecifiers(source: string): string[] {
  const specifiers: string[] = []
  const patterns = [
    /import\s+(?:type\s+)?[^'"]*?from\s+['"]([^'"]+)['"]/g,
    // Side-effect-only import (no `from`), e.g. `import '@/theme/cobraTheme'` —
    // still a real module import that would otherwise bypass this gate.
    /import\s+['"]([^'"]+)['"]/g,
    /import\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /require\(\s*['"]([^'"]+)['"]\s*\)/g,
    /import\s*\(\s*`([^`$]+)`\s*\)/g,
    // Re-exports pull the module in just the same: `export { X } from '...'`,
    // `export * from '...'`, `export * as ns from '...'`, `export type { T } from '...'`.
    /export\s*(?:type\s+)?(?:\*(?:\s+as\s+[\w$]+)?|\{[^}]*\})\s*from\s*['"]([^'"]+)['"]/g,
  ]

  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      const specifier = match[1]
      if (specifier !== undefined) specifiers.push(specifier)
    }
  }

  // `import.meta.glob` pulls modules in too: one pattern, or an array of them. The type argument
  // may hold parentheses, quotes and `;` (`<Record<string, () => unknown>>`, `<{ kind: 'a' }>`).
  const globs =
    /import\.meta\.glob(?:<[\s\S]*?>)?\s*\(\s*(\[[^\]]*\]|'[^']*'|"[^"]*"|`[^`$]*`)/g
  for (const call of source.matchAll(globs)) {
    for (const literal of (call[1] ?? '').matchAll(/['"`]([^'"`]+)['"`]/g)) {
      const specifier = literal[1]
      if (specifier !== undefined && !specifier.startsWith('!')) specifiers.push(specifier)
    }
  }

  return specifiers
}

export interface Violation {
  file: string
  specifier: string
}

export function findViolations(filesByPath: Record<string, string>): Violation[] {
  const violations: Violation[] = []

  for (const [file, source] of Object.entries(filesByPath)) {
    for (const specifier of extractImportSpecifiers(source)) {
      if (FORBIDDEN_SPECIFIER_PATTERNS.some(pattern => pattern.test(specifier))) {
        violations.push({ file, specifier })
      }
    }
  }

  return violations
}
