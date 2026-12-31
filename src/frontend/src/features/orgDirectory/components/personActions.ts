/**
 * features/orgDirectory/components/personActions.ts
 * ---------------------------------------------------------------------------
 * The five per-person actions, their confirm and success copy, the reset-link availability rule,
 * and the 409/404/400 -> message mapping. Pure data; the dialog and table render it. Messages
 * are plain words (shown beside an icon, never colour).
 */

import type { OrgPersonPatch } from '../types'

export type PersonActionKind = 'grantAdmin' | 'revokeAdmin' | 'disable' | 'enable' | 'resetPassword'

/** The PATCH body for an action, or null for the reset-link action (a POST). */
export function patchFor(kind: PersonActionKind): OrgPersonPatch | null {
  switch (kind) {
    case 'grantAdmin': return { isOrgAdmin: true }
    case 'revokeAdmin': return { isOrgAdmin: false }
    case 'disable': return { disabled: true }
    case 'enable': return { disabled: false }
    case 'resetPassword': return null
  }
}

export function actionTitle(kind: PersonActionKind): string {
  switch (kind) {
    case 'grantAdmin': return 'Make an organization admin?'
    case 'revokeAdmin': return 'Remove organization admin?'
    case 'disable': return 'Disable this person?'
    case 'enable': return 'Enable this person?'
    case 'resetPassword': return 'Create a password-reset link?'
  }
}

export function actionBody(kind: PersonActionKind): string {
  switch (kind) {
    case 'grantAdmin':
      return 'can invite and manage everyone in the organization, create exercises, and add themselves as a planner to any '
        + 'exercise that is not archived. Their account gets staff access if it has none.'
    case 'revokeAdmin':
      return 'loses organization admin and is signed out of any organization session. Their exercise assignments are kept.'
    case 'disable':
      return 'will be signed out everywhere and cannot sign in until enabled again.'
    case 'enable':
      return 'will be able to sign in again.'
    case 'resetPassword':
      return 'gets a one-time link that replaces any earlier link. Where Pulse sends email it is emailed to them; otherwise it is shown once for you to copy and give them.'
  }
}

export function actionConfirmLabel(kind: PersonActionKind): string {
  switch (kind) {
    case 'grantAdmin': return 'Make admin'
    case 'revokeAdmin': return 'Remove admin'
    case 'disable': return 'Disable'
    case 'enable': return 'Enable'
    case 'resetPassword': return 'Create link'
  }
}

/**
 * The short success sentence lifted into the page's polite `role="status"` region (W-003), so a
 * screen-reader user hears that the action worked after the dialog closes.
 */
export function successMessage(kind: PersonActionKind, displayName: string): string {
  switch (kind) {
    case 'grantAdmin': return `${displayName} is now an org admin.`
    case 'revokeAdmin': return `${displayName} is no longer an org admin.`
    case 'disable': return `${displayName} was disabled.`
    case 'enable': return `${displayName} was enabled.`
    case 'resetPassword': return `Reset link created for ${displayName}.`
  }
}

/** The success sentence when the reset link went by email only (#895 W-001: no link is shown). */
export function resetEmailedMessage(displayName: string): string {
  return `Reset link emailed to ${displayName}.`
}

/** What the dialog says after an emailed reset: where it went and that the old link is void. */
export function resetEmailedDetail(email: string | null): string {
  const to = email ?? 'their email address'
  return `The reset link was emailed to ${to}. It works once, for 60 minutes, and any earlier link no longer works.`
}

/**
 * What the dialog says when email is on but the send was not confirmed (#895 W-001): no link is
 * shown either, so the admin tries again, and the new link replaces this one.
 */
export const RESET_EMAIL_NOT_CONFIRMED =
  'The reset email could not be confirmed as sent, and no link is shown while email is on. Try again: a new link replaces this one.'

/** Email on, but no email on file: nothing can be sent, and retrying will not help. */
export const RESET_NO_EMAIL_ON_FILE =
  'This person has no email address, so the reset link cannot be emailed. Add their email with Edit details first.'

/** The extra confirm line when an org admin removes their OWN org-admin role (S4). */
export const SELF_REVOKE_NOTE = 'You will be signed out of the organization view.'

/**
 * Why the reset-link action is unavailable for a row, or null when it is available (S3). The server
 * would 409 both cases (`target-is-org-admin`, `person-disabled`); the mappings below stay for a
 * stale row. Shown as visible text beside the disabled button, not only as a tooltip.
 */
export function resetUnavailableReason(person: {
  readonly orgRole: 'orgAdmin' | null
  readonly disabled: boolean
}): string | null {
  if (person.orgRole === 'orgAdmin') return 'Not for org admins: they reset their own password.'
  if (person.disabled) return 'Not while disabled: enable them first.'
  return null
}

/**
 * The invite row action a person gets, or null (#849, #862 S-004):
 *   - `'invite'`: no email and no password (typically a legacy allowlist staffer); the by-id invite
 *     saves their email, so no duplicate person is created.
 *   - `'resend'` (labelled "Send invite"): an email on file but no Pulse password yet (an unused
 *     or expired invite, or an allowlist staffer who was never invited); a fresh invite to the
 *     stored address.
 * Never for a disabled person or an org admin: the server would refuse both (409
 * `person-disabled` / `target-is-org-admin`), so the button is not shown at all.
 */
export function inviteActionFor(person: {
  readonly email: string | null
  readonly hasPassword: boolean
  readonly disabled: boolean
  readonly orgRole: 'orgAdmin' | null
}): 'invite' | 'resend' | null {
  if (person.hasPassword || person.disabled || person.orgRole === 'orgAdmin') return null
  return person.email === null ? 'invite' : 'resend'
}

/** Maps a failure to words. `status`/`code` come from `OrgPeopleError`. */
export function errorMessage(status: number | undefined, code: string | undefined): string {
  if (status === 409) {
    switch (code) {
      case 'last-org-admin':
        return 'The organization must keep at least one enabled admin. Make another person an admin first.'
      case 'cannot-disable-self':
        return 'You cannot disable your own account.'
      case 'target-is-org-admin':
        return 'You cannot create a reset link for another organization admin. They can reset their own password.'
      case 'person-disabled':
        return 'This person is disabled, so a reset link would not work. Enable them first.'
      case 'person-has-no-email':
        return RESET_NO_EMAIL_ON_FILE
      case 'person-has-no-password':
        return 'This person has not set a password yet. '
          + 'Ask them to open their invite link and choose one, or to sign in once with their work '
          + 'account where that is offered. Then make them an admin.'
      default:
        return 'The change conflicts with the current state. The list has been refreshed; try again.'
    }
  }
  if (status === 404) return 'This person is no longer in your organization. The list has been refreshed.'
  if (status === 503 && code === 'reset-link-unavailable') {
    return 'Reset links are not available because no sign-in address is configured.'
  }
  if (status === 400) return 'The request was not valid. Refresh the page and try again.'
  return 'Something went wrong and nothing was changed. Try again.'
}

/** Maps an invite failure to words (shown beside an icon). */
export function inviteErrorMessage(status: number | undefined, code: string | undefined): string {
  if (status === 400) {
    if (code === 'invalid-email') return 'Enter a valid email address.'
    if (code === 'invalid-display-name') return 'Enter a display name.'
    return 'The request was not valid. Check the email and name and try again.'
  }
  if (status === 409) {
    switch (code) {
      case 'already-active':
        return 'This person already has a password. Use Reset link for them instead.'
      case 'person-disabled':
        return 'This person is disabled, so an invite would not work. Enable them first.'
      case 'target-is-org-admin':
        return 'This person is another organization admin and cannot be re-invited. They can reset their own password.'
      case 'email-in-use':
        return 'Another person in your organization already has this email. Check the address and try again.'
      case 'email-mismatch':
        return 'This person already has a different email on file. Invite them with that address.'
      default:
        return 'The invite conflicts with the current state. The list has been refreshed; try again.'
    }
  }
  if (status === 404) return 'This person is no longer in your organization. The list has been refreshed.'
  if (status === 503 && code === 'invite-link-unavailable') {
    return 'Invite links are not available because no sign-in address is configured.'
  }
  return 'Something went wrong and no invite was created. Try again.'
}

// ---------------------------------------------------------------------------
// Edit details (#884): display name + email.
// ---------------------------------------------------------------------------

export const MAX_DISPLAY_NAME = 200

/** The server's email bound (`Person.MaxEmailLength`, the RFC 5321 path limit). */
export const MAX_EMAIL = 254

/** Helper text under the email field. */
export const EDIT_EMAIL_HELP =
  'Changing the email signs this person out everywhere and cancels any unused invite or reset '
  + 'link. They keep their password and sign in with the new address.'

/** Shown on the caller's own row when the email was changed. */
export const EDIT_SELF_EMAIL_NOTE = 'You will be signed out.'

/** Visible reason the email field is locked for another organization admin. */
export const PEER_ADMIN_EMAIL_REASON =
  'Not for other org admins: only they can change their own email. Their display name can be edited.'

/** Success sentence for the page's polite status region. */
export function editSuccessMessage(displayName: string, signedOut: boolean): string {
  return `${displayName}'s details were updated.${signedOut ? ' You will be signed out.' : ''}`
}

/** Client-side mirror of the server rules. Returns field messages, or nulls when valid. */
export function validateEdit(
  displayName: string,
  email: string,
  emailLocked: boolean,
): { readonly displayName: string | null; readonly email: string | null } {
  const name = displayName.trim()
  let nameError: string | null = null
  if (name.length === 0) nameError = 'Enter a display name.'
  else if (name.length > MAX_DISPLAY_NAME) {
    nameError = `The display name must be ${MAX_DISPLAY_NAME} characters or fewer.`
  }
  const trimmed = email.trim()
  let emailError: string | null = null
  if (!emailLocked && !/^[^\s@]+@[^\s@]+$/.test(trimmed)) {
    emailError = 'Enter a valid email address. An email cannot be removed.'
  } else if (!emailLocked && trimmed.length > MAX_EMAIL) {
    emailError = `The email must be ${MAX_EMAIL} characters or fewer.`
  }
  return { displayName: nameError, email: emailError }
}

/**
 * Prefix for a failure AFTER an earlier field of the same save succeeded (#884 review W-2):
 * the admin must know the name is already saved and only the email is outstanding.
 */
export const EDIT_PARTIAL_PREFIX = 'The display name was saved. The email was not changed: '

/** The same, when the email request's outcome is unknown (no response, or a server error). */
export const EDIT_PARTIAL_UNSURE_PREFIX =
  'The display name was saved. The email may not have been changed: '

/** Maps an edit-details failure to words (shown beside an icon). */
export function editErrorMessage(status: number | undefined, code: string | undefined): string {
  if (status === 400) {
    if (code === 'invalid-display-name') {
      return `Enter a display name of 1 to ${MAX_DISPLAY_NAME} characters.`
    }
    if (code === 'invalid-email') return 'Enter a valid email address. An email cannot be removed.'
    return 'The request was not valid. Check the name and email and try again.'
  }
  if (status === 409) {
    switch (code) {
      case 'email-in-use':
        return 'Another person in your organization already has this email. Use a different address.'
      case 'target-is-org-admin':
        return 'You cannot change another organization admin\'s email. Their display name can be changed.'
      default:
        return 'Someone else changed this person at the same time. The list has been refreshed; try again.'
    }
  }
  if (status === 403) return 'You are no longer an organization admin, so you cannot edit people.'
  if (status === 404) return 'This person is no longer in your organization. The list has been refreshed.'
  return 'Something went wrong. Try again.'
}

// ---------------------------------------------------------------------------
// Delete a person (#885).
// ---------------------------------------------------------------------------

/** Visible reason Delete is disabled on another org admin's row (the server 409s it). */
export const PEER_ADMIN_DELETE_REASON = 'Select Remove admin first.'

/**
 * Whether the row offers Delete: `'none'` for the caller's own row, `'blocked'` (shown disabled
 * with {@link PEER_ADMIN_DELETE_REASON}) for another org admin, else `'enabled'`.
 */
export function deleteAvailabilityFor(
  person: { readonly orgRole: 'orgAdmin' | null },
  isSelf: boolean,
): 'none' | 'blocked' | 'enabled' {
  if (isSelf) return 'none'
  return person.orgRole === 'orgAdmin' ? 'blocked' : 'enabled'
}

/** The consequences listed in the confirm dialog, in plain words. */
export const DELETE_CONSEQUENCES: readonly string[] = [
  'They can no longer sign in. Their links stop working and they are signed out.',
  'They are removed from every exercise they are on.',
  'Their name stays in past exercise records and history.',
  'This cannot be undone from Pulse. Inviting their email again creates a new person.',
]

/** Success sentence for the page's polite status region. */
export function deleteSuccessMessage(displayName: string): string {
  return `${displayName} was deleted.`
}

/** Announced when the delete 404s: the person was already removed (dialog closes). */
export function deleteAlreadyRemovedMessage(displayName: string): string {
  return `${displayName} was already removed. The list has been refreshed.`
}

/** Maps a delete failure to words (shown beside an icon). */
export function deleteErrorMessage(status: number | undefined, code: string | undefined): string {
  if (status === 409) {
    switch (code) {
      case 'cannot-delete-self':
        return 'You cannot delete your own account.'
      case 'target-is-org-admin':
        return 'This person is an organization admin. Select Remove admin on their row to revoke their org admin role first, then delete them.'
      case 'last-planner':
        return 'This person is the only planner of an exercise. Add another planner to that exercise first, then delete them.'
      default:
        return 'Someone else changed this person at the same time. The list has been refreshed; try again.'
    }
  }
  if (status === 403) return 'You are no longer an organization admin, so you cannot delete people.'
  if (status === 404) return 'This person is already gone from your organization. The list has been refreshed.'
  return 'Something went wrong and nothing was deleted. Try again.'
}
