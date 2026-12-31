import type { StaffPersona } from '@/features/personas'

/**
 * `persona` with today's answer to "is this a participant's own account?" (#1102). A console keeps
 * the persona as it was when it was picked; a participant may have been given it since, and the
 * tick that writing as them needs depends on it.
 */
export function withCurrentHolder<T extends Pick<StaffPersona, 'id' | 'heldByParticipant'>>(
  persona: T,
  personas: readonly StaffPersona[],
): T {
  const current = personas.find(candidate => candidate.id === persona.id)
  if (!current || (current.heldByParticipant === true) === (persona.heldByParticipant === true)) {
    return persona
  }
  return { ...persona, heldByParticipant: current.heldByParticipant === true }
}
