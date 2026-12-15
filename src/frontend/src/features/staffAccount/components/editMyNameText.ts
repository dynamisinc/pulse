/**
 * features/staffAccount/components/editMyNameText.ts
 * ---------------------------------------------------------------------------
 * The words and the client-side rule of "Edit my name" (story 31, #886), in one place so the
 * dialog and its tests cannot drift. The rule mirrors the server's (trimmed, 1..200 characters,
 * `invalid-display-name`); the server stays the authority.
 */

/** The server's bound (`Person.MaxDisplayNameLength`). */
export const MAX_DISPLAY_NAME = 200

/** Helper text under the field. */
export const NAME_HELP =
  `Up to ${MAX_DISPLAY_NAME} characters. Other staff see this name in the console, in People and in exports.`

/** Shown when the staff record is linked to the Dynamis identity provider (#884 note). */
export const DYNAMIS_NOTE =
  'You sign in through Dynamis. Your next Dynamis sign-in may replace this name in exercise '
  + 'exports with the name on your Dynamis account. Your name in Pulse stays as you set it here.'

/** The client-side check; `null` when the name is acceptable. */
export function validateName(displayName: string): string | null {
  const name = displayName.trim()
  if (name.length === 0) return 'Enter your name.'
  if (name.length > MAX_DISPLAY_NAME) return `Your name must be ${MAX_DISPLAY_NAME} characters or fewer.`
  return null
}

/** The words for a failed save, from the HTTP status and server code. */
export function saveErrorMessage(status: number | undefined, code: string | undefined): string {
  if (code === 'invalid-display-name' || code === 'invalid-request') {
    return `Enter a name of 1 to ${MAX_DISPLAY_NAME} characters.`
  }
  if (status === 401) return 'Your session has ended. Sign in again to change your name.'
  if (status === 403) return 'Your account can no longer be changed. Ask an org admin for help.'
  if (code === 'concurrent-change') return 'Someone else changed your details at the same time. Try again.'
  if (status === undefined) return 'Pulse could not be reached. Check your connection and try again.'
  return 'Your name could not be saved. Try again.'
}

/** The polite announcement after a save. */
export function savedMessage(displayName: string): string {
  return `Your name is now ${displayName}.`
}
