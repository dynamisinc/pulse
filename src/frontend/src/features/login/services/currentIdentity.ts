/**
 * features/login/services/currentIdentity.ts
 * ---------------------------------------------------------------------------
 * Who this browser is already signed in as, for the group-link page (feature: easy-login,
 * story 15): a guest who taps the link again should carry on, not become a second person.
 *
 * Asks the server only when tokens are stored, and never throws: any doubt (expired, another
 * exercise, a view-only session, no answer in 5 s) is "nobody", and the guest gets the name
 * form. World: participant (pre-auth). No UI.
 */

import { getAccessToken, resolveSession } from '@/core/auth'
import { resolveExerciseContext } from '@/core/exerciseContext'
import { resolvePersonas } from '@/features/personas/personaService'

const TIMEOUT_MS = 5_000

export type CurrentIdentity =
  | { readonly kind: 'nobody' }
  /** Signed in to the staff console: joining here would sign them out of it. */
  | { readonly kind: 'staff' }
  | { readonly kind: 'participant'; readonly name: string }

const NOBODY: CurrentIdentity = { kind: 'nobody' }

async function resolve(): Promise<CurrentIdentity> {
  const session = await resolveSession({ timeoutMs: TIMEOUT_MS })
  if (session.world === 'staff') return { kind: 'staff' }
  if (session.isReadOnly || session.personaId === undefined) return NOBODY
  const [exercise, personas] = await Promise.all([resolveExerciseContext(), resolvePersonas()])
  if (exercise.exerciseId !== session.exerciseId) return NOBODY
  const persona = personas.find(candidate => candidate.id === session.personaId)
  return persona === undefined ? NOBODY : { kind: 'participant', name: persona.displayName }
}

export async function resolveCurrentIdentity(): Promise<CurrentIdentity> {
  if (getAccessToken() === null) return NOBODY
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      resolve(),
      new Promise<CurrentIdentity>(done => {
        timer = setTimeout(() => done(NOBODY), TIMEOUT_MS)
      }),
    ])
  } catch {
    return NOBODY
  } finally {
    clearTimeout(timer)
  }
}
