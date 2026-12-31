/**
 * features/participantAdmin/components/people/personaChange.ts
 * ---------------------------------------------------------------------------
 * The words and choices behind "Change persona" on a roster row (#1099), kept out of the dialog so
 * each is tested directly. World: STAFF. Pure functions, no UI.
 */

import type { StaffPersona } from '@/features/personas'
import type { RosterError } from '../../services/rosterService'
import type { RosterEntryDto, RosterPersonaChangeDto } from '../../types'

/** The select's value for the participant's own citizen persona. No handle holds a space. */
export const OWN_CITIZEN = 'own citizen'

/** The option the participant already is, which the dialog does not offer. */
export function heldAs(entry: RosterEntryDto): string | undefined {
  if (entry.persona === undefined) return undefined
  if (entry.persona.kind === 'org') return entry.persona.handle
  return entry.persona.autoCreated ? OWN_CITIZEN : undefined
}

/** The organization personas a participant may hold, by name. The list has no archived ones. */
export function orgPersonaOptions(personas: readonly StaffPersona[]): StaffPersona[] {
  return personas
    .filter(persona => persona.kind === 'org')
    .sort((a, b) => a.displayName.localeCompare(b.displayName))
}

/** What the change does, before staff choose. */
export function consequenceText(entry: RosterEntryDto): string {
  const { name, persona, liveSessions } = entry
  const now = persona === undefined
    ? `${name} has no persona and cannot post yet.`
    : `${name}'s persona is @${persona.handle} now. Posts already made stay under @${persona.handle}.`
  const session = liveSessions > 0
    ? ` ${name} stays signed in, and the next post carries the new persona. Ask them to reload the`
      + ' page so their own screen shows it too.'
    : ''
  const access = entry.access === 'disabled'
    ? ` ${name} stays disabled, and has the new persona if you enable them again.`
    : ''
  return now + session + access
}

/** What choosing this persona also does, if anything. */
export function selectionNote(persona: StaffPersona | undefined): string | undefined {
  if (persona === undefined) return undefined
  if (persona.heldByParticipant === true) {
    return 'Another participant already posts as this persona. Both can use it.'
  }
  return persona.castable === true
    ? 'This persona is in the AI cast. The AI stops posting as it.'
    : undefined
}

/** The page's announcement after a change. */
export function changedMessage(name: string, result: RosterPersonaChangeDto): string {
  return [`${name} now posts as @${result.persona.handle}.`, ...(result.warnings ?? [])].join(' ')
}

export function personaFailureMessage(error: RosterError, name: string): string {
  if (error.status === 401 || error.status === 403) {
    return 'You don\'t have access to change this roster.'
  }
  if (error.status === 404) {
    return `${name} is no longer on this roster. The list has been refreshed.`
  }
  if (error.status === undefined) {
    return 'Could not reach the server. Check your connection and try again.'
  }
  return `The persona was not changed: ${
    error.serverMessage ?? 'the server could not complete the change. Try again.'
  }`
}
