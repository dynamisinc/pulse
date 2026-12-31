/** credentialActions (#576): which credential buttons a row offers, and the refusal wording. */
import { describe, expect, it } from 'vitest'
import { RosterError } from '../../services/rosterService'
import { makeEntry } from '../../test/fixtures'
import {
  canIssueResetLink,
  canIssueTemporaryPassword,
  credentialConfirmText,
  credentialFailureMessage,
} from './credentialActions'

describe('which credential actions a row offers', () => {
  it('Reset link is offered to every enabled participant, never a disabled one', () => {
    expect(canIssueResetLink(makeEntry({ access: 'enabled' }))).toBe(true)
    expect(canIssueResetLink(makeEntry({ access: 'disabled' }))).toBe(false)
  })

  it('Temporary password needs hasEmail === false (absent = unknown = hidden)', () => {
    expect(canIssueTemporaryPassword(makeEntry({ hasEmail: false }))).toBe(true)
    expect(canIssueTemporaryPassword(makeEntry({ hasEmail: true }))).toBe(false)
    expect(canIssueTemporaryPassword(makeEntry({ hasEmail: undefined }))).toBe(false)
    expect(canIssueTemporaryPassword(makeEntry({ hasEmail: false, access: 'disabled' }))).toBe(false)
  })
})

describe('credentialConfirmText', () => {
  it('the temporary password confirm warns: one sign-in, then a new password', () => {
    const text = credentialConfirmText('temporaryPassword', 'Dana')
    expect(text.body).toContain('one sign-in only')
    expect(text.body).toContain('must then choose a new password')
    expect(text.body).toContain('shown once')
  })

  it('the reset link confirm says it is shown once', () => {
    expect(credentialConfirmText('resetLink', 'Dana').body).toContain('shown once')
  })
})

describe('credentialFailureMessage', () => {
  const fail = (status: number | undefined, code?: string) =>
    new RosterError('x', { status, code })

  it.each([
    [409, 'account-disabled', 'resetLink', /access is disabled/],
    [409, 'account-disabled', 'temporaryPassword', /access is disabled/],
    [409, 'account-has-email', 'temporaryPassword', /email on file/],
    [409, 'passwords-off', 'resetLink', /Passwords are off for this exercise/],
    [503, 'reset-link-unavailable', 'resetLink', /aren't available right now/],
    [404, undefined, 'resetLink', /no longer on this roster/],
    [403, undefined, 'resetLink', /don't have access/],
    [undefined, undefined, 'resetLink', /Could not reach the server/],
    [500, undefined, 'temporaryPassword', /Could not create a temporary password for Dana/],
  ] as const)('%s %s (%s) reads as plain text', (status, code, kind, pattern) => {
    expect(credentialFailureMessage(fail(status, code), kind, 'Dana')).toMatch(pattern)
  })
})
