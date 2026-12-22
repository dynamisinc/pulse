/**
 * features/controller/personaEdit/handleRule.test.ts
 * Persona create (#55): the client mirror of the handle rule — one leading @ stripped, then
 * 1-30 of A-Z a-z 0-9 _.
 */
import { describe, expect, it } from 'vitest'
import { HANDLE_MAX, handleProblem, normalizeHandle } from './handleRule'

describe('normalizeHandle', () => {
  it('strips exactly ONE leading @ and surrounding whitespace, keeps case', () => {
    expect(normalizeHandle('@KestrelWater')).toBe('KestrelWater')
    expect(normalizeHandle('  @a_b  ')).toBe('a_b')
    expect(normalizeHandle('@@x')).toBe('@x')
    expect(normalizeHandle('Kestrel')).toBe('Kestrel')
  })
})

describe('handleProblem', () => {
  it('accepts 1..30 letters, digits and underscores, with or without @', () => {
    expect(handleProblem('a')).toBeUndefined()
    expect(handleProblem('@Kestrel_Water_9')).toBeUndefined()
    expect(handleProblem('x'.repeat(HANDLE_MAX))).toBeUndefined()
  })

  it('refuses empty, only-@, too long, spaces, punctuation, accents and a second @', () => {
    expect(handleProblem('')).toBe('Handle is required.')
    expect(handleProblem('@')).toBe('Handle is required.')
    expect(handleProblem('x'.repeat(HANDLE_MAX + 1))).toMatch(/at most 30 characters \(1 over\)/)
    for (const bad of ['has space', 'dash-ed', 'dot.ted', 'café', '@@x', 'emoji😀']) {
      expect(handleProblem(bad)).toMatch(/letters A-Z, numbers 0-9 and underscores/)
    }
  })
})

describe('trimming matches .NET string.Trim() (Char.IsWhiteSpace)', () => {
  it('trims NEL (U+0085), NBSP and ideographic space, which .NET trims', () => {
    expect(normalizeHandle('\u0085abc\u0085')).toBe('abc')
    expect(normalizeHandle('\u00a0@abc\u3000')).toBe('abc')
    expect(handleProblem('\u0085abc')).toBeUndefined()
  })

  it('does NOT trim a BOM (U+FEFF): a pasted BOM-prefixed handle fails like the server', () => {
    expect(normalizeHandle('\uFEFFabc')).toBe('\uFEFFabc')
    expect(handleProblem('\uFEFFabc')).toMatch(/letters A-Z, numbers 0-9 and underscores/)
    expect(handleProblem('\uFEFF@abc')).toBeDefined()
  })
})
