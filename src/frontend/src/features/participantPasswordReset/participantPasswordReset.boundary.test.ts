/**
 * Two-worlds guard for the participant forgot / reset pages (#576): they are PARTICIPANT surfaces,
 * so they import nothing from `@/theme`, `@mui/*` or the staff features, never log, never inject
 * HTML, and never put the reset token in a query string. Reads the REAL source (Vite `?raw`).
 */
import { describe, expect, it } from 'vitest'

const SOURCES = import.meta.glob(
  ['./pages/*.tsx', './services/*.ts', './resetToken.ts', '!./**/*.test.*'],
  { eager: true, query: '?raw', import: 'default' },
) as Record<string, string>

function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')
}

function specifiers(source: string): string[] {
  return [...source.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map(m => m[1] ?? '')
}

describe('participantPasswordReset — participant world boundary', () => {
  it('scans the real files (not vacuous)', () => {
    expect(Object.keys(SOURCES).sort()).toEqual([
      './pages/ParticipantForgotPasswordPage.tsx',
      './pages/ParticipantResetPasswordPage.tsx',
      './resetToken.ts',
      './services/participantPasswordService.ts',
    ])
  })

  it.each(Object.keys(SOURCES))('%s imports no COBRA theme, MUI or staff feature', path => {
    for (const spec of specifiers(code(SOURCES[path] ?? ''))) {
      expect(spec, `${path} imports ${spec}`).not.toMatch(
        /^@\/theme|^@mui\/|cobra|styledComponents|staffPasswordReset|participantAdmin/i,
      )
    }
  })

  it.each(Object.keys(SOURCES))('%s never logs, injects HTML or stores the token', path => {
    const source = code(SOURCES[path] ?? '')
    expect(source).not.toMatch(/\bconsole\s*\./)
    expect(source).not.toMatch(/dangerouslySetInnerHTML|innerHTML\s*=/)
    expect(source).not.toMatch(/\b(localStorage|sessionStorage)\b/)
  })

  it('the pages show the product label only, never the exercise name', () => {
    for (const path of ['./pages/ParticipantForgotPasswordPage.tsx', './pages/ParticipantResetPasswordPage.tsx']) {
      const source = code(SOURCES[path] ?? '')
      expect(source).not.toMatch(/exerciseName|resolveExerciseContext/)
    }
  })

  it('the token is never put in a query string', () => {
    for (const source of Object.values(SOURCES)) {
      expect(code(source)).not.toMatch(/\?token=|[?&]resetToken=|search:\s*['"`]/)
    }
  })
})
