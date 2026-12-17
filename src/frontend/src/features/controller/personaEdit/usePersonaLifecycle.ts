/**
 * features/controller/personaEdit/usePersonaLifecycle.ts
 * ---------------------------------------------------------------------------
 * The ARCHIVE / RESTORE / SAVE-TO-LIBRARY flows of a persona (persona-management story 01, #53;
 * XC-010 soft archive, XC-004 telemetry, XC-001 scope). STAFF world. The sibling of
 * `usePersonaEdit` / `usePersonaCreate`:
 *
 *   const { archive, restore, saveToLibrary, busy, error, clearError } = usePersonaLifecycle()
 *   const ok = await archive(persona)             // true | false
 *
 * On a 2xx each action does exactly these, in order, each step guarded on its own (the server
 * change has happened, so a failure in a later step must never read as "failed"):
 *
 *   1. `invalidatePersonas()`: every mounted `useStaffPersonas()` / `usePersonas()` re-reads, so
 *      the picker (whose server list now omits an archived persona) and the Settings list update;
 *   2. ARCHIVE only: `deselectPersona(id)`: if the console holds this persona as its ACTIVE
 *      persona (or in its recents or pins) it is cleared, so an archived persona is never kept
 *      as active. Only when an `<ActivePersonaProvider>` exists (Settings has none);
 *   3. SAVE TO LIBRARY only: `invalidateTemplates()` so an open library / create dialog lists it;
 *   4. emits exactly ONE `steering_action` `{ action: 'persona_archive' | 'persona_restore' |
 *      'persona_save_template' | 'persona_cast_toggle' }` (the last also carries `castable`),
 *      target `{ persona, id }`: never a name or handle.
 *
 * The exercise scope is read OPTIONALLY (the Settings page mounts this hook with the page, and the
 * page's own tests have no scope): with no scope nothing can be attributed to an exercise, so the
 * action still happens but no event is emitted. In the real app a scope always exists.
 *
 * A failure does none of that: `error` carries the sentence (the server's 409 verbatim) and
 * nothing is emitted. Single-flight: a second action while one runs is ignored (`false`).
 */

import { useCallback, useMemo, useRef, useState } from 'react'
import { scenarioNow } from '@/core/clock'
import { useOptionalSession } from '@/core/auth/session'
// The LEAF module (as `personaService` does): the optional read never throws outside a provider.
import { useOptionalExerciseContext } from '@/core/exerciseContext/exerciseContext'
import { buildAndEmit } from '@/core/telemetry'
import { wallClockNowIso } from '@/core/time/wallClock'
import type { PersonaLibraryTemplate, StaffPersona } from '@/features/personas'
import { invalidatePersonas } from '@/features/personas/personaService'
import { invalidateTemplates } from '@/features/personaLibrary/hooks/usePersonaLibrary'
import { useOptionalActivePersona } from '../hooks/useActivePersona'
import {
  resolveMockControllerIdentity,
  resolveSessionControllerIdentity,
} from '../identity/controllerIdentity'
import { useStaffDisplayName } from '@/features/staffAccount/hooks/useStaffProfile'
import { toPersonaEditError } from './personaEditService'
import {
  archivePersona,
  restorePersona,
  savePersonaToLibrary,
  setPersonaCastable,
} from './personaLifecycleService'

export type PersonaLifecycleAction =
  | 'persona_archive'
  | 'persona_restore'
  | 'persona_save_template'
  | 'persona_cast_toggle'

export interface UsePersonaLifecycleResult {
  /** Archives `persona`; `true` when the server accepted it. */
  archive(persona: Pick<StaffPersona, 'id'>): Promise<boolean>
  restore(persona: Pick<StaffPersona, 'id'>): Promise<boolean>
  /** Saves `persona` to the library; resolves with the new template, `undefined` on failure. */
  saveToLibrary(persona: Pick<StaffPersona, 'id'>): Promise<PersonaLibraryTemplate | undefined>
  /**
   * Engine cast toggle (#971): sets whether the AI may post as `persona`; `true` when the server
   * accepted it. Emits one `steering_action` `persona_cast_toggle` `{ action, castable }` on
   * success only, and refreshes the staff persona reads.
   */
  setCastable(persona: Pick<StaffPersona, 'id'>, castable: boolean): Promise<boolean>
  readonly busy: boolean
  /** The last failure's sentence, verbatim for a 400 / 409; `undefined` for none. */
  readonly error: string | undefined
  clearError(): void
}

export function usePersonaLifecycle(): UsePersonaLifecycleResult {
  // OPTIONAL scope: the Settings -> Personas section mounts this hook with the page, and the
  // page's own tests mount it with no exercise scope. The real app always has one (the staff
  // tree sits under `ExerciseContextProvider`), so an action there always emits; with no scope
  // there is no exercise to attribute an XC-004 event to, so it emits nothing.
  const scope = useOptionalExerciseContext()
  const session = useOptionalSession()
  const displayName = useStaffDisplayName()
  const exerciseId = scope?.exerciseId
  const timeZone = scope?.timeZone
  const identity = useMemo(
    () =>
      resolveSessionControllerIdentity(session, displayName)
      ?? (exerciseId !== undefined ? resolveMockControllerIdentity(exerciseId) : null),
    [session, displayName, exerciseId],
  )
  const deselectPersona = useOptionalActivePersona()?.deselectPersona
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const inFlightRef = useRef(false)

  const emit = useCallback(
    (
      action: PersonaLifecycleAction,
      personaId: string,
      extra?: Readonly<Record<string, boolean>>,
    ) => {
      if (exerciseId === undefined || timeZone === undefined || identity === null) {
        console.warn(`usePersonaLifecycle: no exercise scope, so ${action} telemetry was skipped`)
        return
      }
      try {
        buildAndEmit({
          exerciseId,
          eventType: 'steering_action',
          channel: 'system',
          actor: { kind: 'system', actingHumanId: identity.actingHumanId, role: identity.role },
          wallClockTime: wallClockNowIso(),
          scenarioTime: scenarioNow().toISOString(),
          timeZone,
          target: { entityType: 'persona', entityId: personaId },
          payload: { action, ...extra },
        })
      } catch (failure) {
        console.error('usePersonaLifecycle: telemetry failed', failure)
      }
    },
    [exerciseId, timeZone, identity],
  )

  /** Runs one action single-flight; `after` is the guarded post-success work. */
  const run = useCallback(
    async <T>(
      personaId: string,
      action: PersonaLifecycleAction,
      call: () => Promise<T>,
      after: () => void,
      extra?: Readonly<Record<string, boolean>>,
    ): Promise<{ readonly ok: true; readonly value: T } | { readonly ok: false }> => {
      if (inFlightRef.current) return { ok: false }
      inFlightRef.current = true
      setBusy(true)
      setError(undefined)
      try {
        const value = await call()
        for (const step of [() => invalidatePersonas(), after]) {
          try {
            step()
          } catch (failure) {
            console.error('usePersonaLifecycle: a post-success step failed', failure)
          }
        }
        emit(action, personaId, extra)
        return { ok: true, value }
      } catch (failure) {
        const problem = toPersonaEditError(failure)
        if (problem.mayHaveSaved) {
          invalidatePersonas()
          invalidateTemplates()
        }
        setError(problem.message)
        return { ok: false }
      } finally {
        inFlightRef.current = false
        setBusy(false)
      }
    },
    [emit],
  )

  const archive = useCallback(
    async (persona: Pick<StaffPersona, 'id'>) =>
      (await run(persona.id, 'persona_archive', () => archivePersona(persona.id),
        () => deselectPersona?.(persona.id))).ok,
    [run, deselectPersona],
  )
  const restore = useCallback(
    async (persona: Pick<StaffPersona, 'id'>) =>
      (await run(persona.id, 'persona_restore', () => restorePersona(persona.id), () => undefined)).ok,
    [run],
  )
  const saveToLibrary = useCallback(
    async (persona: Pick<StaffPersona, 'id'>) => {
      const result = await run(
        persona.id,
        'persona_save_template',
        () => savePersonaToLibrary(persona.id),
        () => invalidateTemplates(),
      )
      return result.ok ? result.value : undefined
    },
    [run],
  )
  const setCastable = useCallback(
    async (persona: Pick<StaffPersona, 'id'>, castable: boolean) =>
      (await run(
        persona.id,
        'persona_cast_toggle',
        () => setPersonaCastable(persona.id, castable),
        () => undefined,
        { castable },
      )).ok,
    [run],
  )
  const clearError = useCallback(() => setError(undefined), [])

  return { archive, restore, saveToLibrary, setCastable, busy, error, clearError }
}
