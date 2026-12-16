/**
 * features/controller/personaEdit/usePersonaCreate.ts
 * ---------------------------------------------------------------------------
 * The CREATE flow of a persona (persona-management story 03 + persona-operation story 05, #55;
 * COR-018 attribution, XC-004 telemetry, XC-001 scope). Staff world. The sibling of
 * `usePersonaEdit`:
 *
 *   const { create, creating, error, clearError } = usePersonaCreate()
 *   const persona = await create(body)        // StaffPersona | undefined
 *
 * `create` POSTs (`createPersona`) and, ONLY on a 201 whose body reads as a persona, does
 * exactly these, in this order:
 *
 *   1. `invalidatePersonas()` — every mounted `useStaffPersonas()` / `usePersonas()` re-resolves,
 *      so the picker and the Settings list show the new persona;
 *   2. `selectPersona(created)` — makes it the console's ACTIVE persona so the controller can
 *      post as it immediately. Only when an `<ActivePersonaProvider>` exists (the Settings page
 *      has none);
 *   3. emits exactly ONE `steering_action` `{ action: 'persona_create' }`, target
 *      `{ persona, id }` — never the name or handle (values stay out of the event stream);
 *   4. returns the persona so the dialog can close / the caller can react.
 *
 * A failure does none of that: `error` carries the text (the server's own sentence for a 400 or
 * 409, verbatim). A 2xx the console could not read (`mayHaveSaved`) still invalidates the lists
 * (the persona probably exists) but selects and emits nothing. Single-flight.
 */

import { useCallback, useRef, useState } from 'react'
import { scenarioNow } from '@/core/clock'
import { useExerciseContext } from '@/core/exerciseContext'
import { buildAndEmit } from '@/core/telemetry'
import { wallClockNowIso } from '@/core/time/wallClock'
import type { StaffPersona } from '@/features/personas'
import { invalidatePersonas } from '@/features/personas/personaService'
import { useOptionalActivePersona } from '../hooks/useActivePersona'
import { useControllerIdentity } from '../identity/controllerIdentity'
import type { CreatePersonaBody } from './personaCreateForm'
import { createPersona, toPersonaCreateError } from './personaCreateService'
import type { PersonaEditFailureKind } from './personaEditService'

export interface UsePersonaCreateResult {
  /** Sends `body`; resolves with the new persona, or `undefined` on failure / while busy. */
  create(body: CreatePersonaBody): Promise<StaffPersona | undefined>
  readonly creating: boolean
  readonly error: string | undefined
  /** `'conflict'` (409: the handle is taken) lets the dialog put focus back on the handle. */
  readonly errorKind: PersonaEditFailureKind | undefined
  clearError(): void
}

export function usePersonaCreate(): UsePersonaCreateResult {
  const { exerciseId, timeZone } = useExerciseContext()
  const { actingHumanId, role } = useControllerIdentity()
  const selectPersona = useOptionalActivePersona()?.selectPersona

  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const [errorKind, setErrorKind] = useState<PersonaEditFailureKind | undefined>(undefined)
  const inFlightRef = useRef(false)

  const create = useCallback(
    async (body: CreatePersonaBody): Promise<StaffPersona | undefined> => {
      if (inFlightRef.current) return undefined
      inFlightRef.current = true
      setCreating(true)
      setError(undefined)
      setErrorKind(undefined)
      try {
        const created = await createPersona(body)

        invalidatePersonas()
        selectPersona?.(created)
        buildAndEmit({
          exerciseId,
          eventType: 'steering_action',
          channel: 'system',
          actor: { kind: 'system', actingHumanId, role },
          wallClockTime: wallClockNowIso(),
          scenarioTime: scenarioNow().toISOString(),
          timeZone,
          target: { entityType: 'persona', entityId: created.id },
          payload: { action: 'persona_create' },
        })
        return created
      } catch (failure) {
        const problem = toPersonaCreateError(failure)
        if (problem.mayHaveSaved) invalidatePersonas()
        setError(problem.message)
        setErrorKind(problem.kind)
        return undefined
      } finally {
        inFlightRef.current = false
        setCreating(false)
      }
    },
    [selectPersona, exerciseId, timeZone, actingHumanId, role],
  )

  const clearError = useCallback(() => {
    setError(undefined)
    setErrorKind(undefined)
  }, [])

  return { create, creating, error, errorKind, clearError }
}
