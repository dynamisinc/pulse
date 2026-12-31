/**
 * features/participantAdmin/components/people/credentialActions.ts
 * ---------------------------------------------------------------------------
 * The decisions behind the roster's two credential actions (#576): "Reset link" and
 * "Temporary password". Pure functions, unit-tested directly: when each is offered, what each
 * confirm says, and how a refusal reads. No message built here contains a secret.
 *
 *   Reset link          any ENABLED participant: a one-time link to choose a new password.
 *   Temporary password  only an ENABLED participant whose `hasEmail === false` (the card
 *                       workflow: no email means no reset email). `hasEmail` absent = unknown,
 *                       so it is NOT offered.
 *
 * World: STAFF. No UI.
 */

import type { RosterError } from '../../services/rosterService'
import type { RosterEntryDto } from '../../types'

export type CredentialKind = 'resetLink' | 'temporaryPassword'

/** True when the "Reset link" button is offered for this row. */
export function canIssueResetLink(entry: RosterEntryDto): boolean {
  return entry.access === 'enabled'
}

/** True when the "Temporary password" button is offered: enabled AND known to have no email. */
export function canIssueTemporaryPassword(entry: RosterEntryDto): boolean {
  return entry.access === 'enabled' && entry.hasEmail === false
}

export function credentialLabel(kind: CredentialKind): string {
  return kind === 'resetLink' ? 'Reset link' : 'Temporary password'
}

export interface CredentialConfirmText {
  readonly title: string
  readonly body: string
  readonly confirmLabel: string
}

export function credentialConfirmText(kind: CredentialKind, name: string): CredentialConfirmText {
  if (kind === 'resetLink') {
    return {
      title: `Create a reset link for ${name}?`,
      body: `This creates a one-time link ${name} can use to choose a new password. Give it to`
        + ` ${name} directly. It is shown once, so copy it before you close this window.`,
      confirmLabel: 'Create reset link',
    }
  }
  return {
    title: `Create a temporary password for ${name}?`,
    body: `${name} has no email on file, so this creates a one-time temporary password to give`
      + ` ${name} directly (for example on their card). It works for one sign-in only, and`
      + ` ${name} must then choose a new password. It is shown once, so copy it before you close`
      + ' this window.',
    confirmLabel: 'Create temporary password',
  }
}

/** Plain-language reason a credential action was refused. Never includes a secret. */
export function credentialFailureMessage(
  error: RosterError,
  kind: CredentialKind,
  name: string,
): string {
  if (error.status === 401 || error.status === 403) {
    return 'You don\'t have access to change this roster.'
  }
  if (error.status === 404) {
    return `${name} is no longer on this roster. The list has been refreshed.`
  }
  if (error.status === 409 && error.code === 'account-disabled') {
    return `${name}'s access is disabled. Enable them first, then try again.`
  }
  if (error.status === 409 && error.code === 'account-has-email') {
    return `${name} has an email on file. Use a reset link instead, or ask them to use`
      + ' "Forgot password?" on the sign-in page.'
  }
  if (error.status === 409 && error.code === 'passwords-off') {
    return 'Passwords are off for this exercise, so this would not let anyone in. A planner can turn'
      + ' them on under Exercise Settings, Sign-in methods.'
  }
  if (error.status === 503 && error.code === 'reset-link-unavailable') {
    return 'Reset links aren\'t available right now: this site\'s address isn\'t set up yet.'
      + ' Ask your administrator.'
  }
  if (error.status === undefined) {
    return 'Could not reach the server. Check your connection and try again.'
  }
  return kind === 'resetLink'
    ? `Could not create a reset link for ${name}. Try again.`
    : `Could not create a temporary password for ${name}. Try again.`
}
