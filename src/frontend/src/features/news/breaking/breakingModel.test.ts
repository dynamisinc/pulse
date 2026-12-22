import { describe, expect, it } from 'vitest'
import { breakingTextOf } from './breakingModel'

describe('breakingTextOf', () => {
  it('returns the controller text verbatim (no trim, no case change)', () => {
    expect(breakingTextOf({ breaking: { text: '  Bridge <b>closed</b> & "open" later  ' } }))
      .toBe('  Bridge <b>closed</b> & "open" later  ')
  })

  it.each([
    ['no payload', undefined],
    ['null payload', null],
    ['empty payload', {}],
    ['breaking null', { breaking: null }],
    ['a bare true (no fake isBreaking)', { breaking: true }],
    ['a string', { breaking: 'BREAKING' }],
    ['an array', { breaking: ['x'] }],
    ['an object without text', { breaking: {} }],
    ['a non-string text', { breaking: { text: 5 } }],
    ['blank text', { breaking: { text: '   ' } }],
    ['empty text', { breaking: { text: '' } }],
  ])('is not breaking: %s', (_name, payload) => {
    expect(breakingTextOf(payload)).toBeNull()
  })
})
