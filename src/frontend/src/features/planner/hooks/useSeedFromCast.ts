/**
 * features/planner/hooks/useSeedFromCast.ts
 * ---------------------------------------------------------------------------
 * The one-action "Seed from cast" flow of the planner Personas panel (persona-management story
 * 02, #54; XC-004 telemetry, XC-001 scope). STAFF world, a hook with no UI, the sibling of
 * `usePersonaLifecycle`:
 *
 *   const { seed, busy, error, clearError } = useSeedFromCast()
 *   const result = await seed(castId, includeInAiCast)     // SeedResult | undefined
 *
 * On a 2xx it does exactly these, each step guarded on its own (the server change has happened,
 * so a failure in a later step must never read as "failed"):
 *   1. `invalidatePersonas()`: every mounted `useStaffPersonas()` / `usePersonas()` re-reads, so
 *      the Personas list shows the new personas;
 *   2. emits ONE `steering_action` `{ action: 'persona_cast_seed', castId, created, skipped,
 *      includeInAiCast }` (counts, never names or handles), target `{ persona-cast, castId }`,
 *      the way `usePersonaLifecycle` emits `persona_cast_toggle`.
 * A refusal (the lifecycle 409, the archived-cast 409, 403, 404...) does none of that: `error`
 * carries the sentence (verbatim for a 409) and nothing is emitted. Single-flight.
 *
 * The exercise scope is read OPTIONALLY (like the lifecycle hook): with no scope nothing can be
 * attributed to an exercise, so the seed still happens but no event is emitted.
 */

import { useCallback, useMemo, useRef, useState } from 'react'
import { scenarioNow } from '@/core/clock'
import { useOptionalSession } from '@/core/auth/session'
import { useOptionalExerciseContext } from '@/core/exerciseContext/exerciseContext'
import { buildAndEmit } from '@/core/telemetry'
import { wallClockNowIso } from '@/core/time/wallClock'
import { invalidatePersonas } from '@/features/personas/personaService'
import {
  resolveMockControllerIdentity,
  resolveSessionControllerIdentity,
} from '@/features/controller/identity/controllerIdentity'
import { useStaffDisplayName } from '@/features/staffAccount/hooks/useStaffProfile'
import { toCastError, seedFromCast } from '@/features/personaLibrary/services/castService'
import type { SeedResult } from '@/features/personaLibrary/types/cast'

export interface UseSeedFromCastResult {
  /** Seeds from `castId`; resolves with the result, `undefined` when refused or failed. */
  seed(castId: string, includeInAiCast: boolean): Promise<SeedResult | undefined>
  readonly busy: boolean
  /** The last failure's sentence (verbatim for a 409); `undefined` for none. */
  readonly error: string | undefined
  clearError(): void
}

export function useSeedFromCast(): UseSeedFromCastResult {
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
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const inFlightRef = useRef(false)

  const emit = useCallback(
    (castId: string, result: SeedResult, includeInAiCast: boolean) => {
      if (exerciseId === undefined || timeZone === undefined || identity === null) {
        console.warn('useSeedFromCast: no exercise scope, so persona_cast_seed telemetry was skipped')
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
          target: { entityType: 'persona-cast', entityId: castId },
          payload: {
            action: 'persona_cast_seed',
            castId,
            created: result.created.length,
            skipped: result.skipped.length,
            includeInAiCast,
          },
        })
      } catch (failure) {
        console.error('useSeedFromCast: telemetry failed', failure)
      }
    },
    [exerciseId, timeZone, identity],
  )

  const seed = useCallback(
    async (castId: string, includeInAiCast: boolean) => {
      if (inFlightRef.current) return undefined
      inFlightRef.current = true
      setBusy(true)
      setError(undefined)
      try {
        const result = await seedFromCast(castId, includeInAiCast)
        try {
          invalidatePersonas()
        } catch (failure) {
          console.error('useSeedFromCast: refreshing the persona list failed', failure)
        }
        emit(castId, result, includeInAiCast)
        return result
      } catch (failure) {
        const problem = toCastError(failure, 'seed')
        if (problem.mayHaveSaved) invalidatePersonas()
        setError(problem.message)
        return undefined
      } finally {
        inFlightRef.current = false
        setBusy(false)
      }
    },
    [emit],
  )
  const clearError = useCallback(() => setError(undefined), [])

  return { seed, busy, error, clearError }
}
