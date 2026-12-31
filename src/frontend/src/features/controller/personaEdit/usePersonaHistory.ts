/**
 * features/controller/personaEdit/usePersonaHistory.ts
 * ---------------------------------------------------------------------------
 * The state behind the persona "History" dialog (persona-management story 04, #56). STAFF world:
 * a hook with no UI. Wraps `personaHistoryService` (list / add / generate) and owns:
 *
 *  - the LIFECYCLE GATE. Backdated history can be added only while the exercise is in build or
 *    staged. The status is read OPTIONALLY off the exercise scope (`useOptionalExerciseContext`);
 *    an unknown status FAILS CLOSED (unavailable). `available` / `unavailableReason` drive the
 *    dialog; the server enforces the same rule (409) and the dialog shows its sentence verbatim.
 *    The check is story 02's `isBuildOrStaged` (legacy `scheduled` counts as build).
 *  - the existing history list (`posts`, newest first) and a refresh after every change.
 *  - TELEMETRY (XC-004): ONE `steering_action` `persona_history_add` `{ count, generated }` per
 *    SUCCESSFUL add (never for a refused one, never for drafts), like `persona_cast_toggle`. The
 *    server emits its own `post` event per created post, with the backdated scenario time.
 *    A successful delete emits `persona_history_delete` `{ count: 1 }` (the server writes none).
 *    `generated` is true when every added item came from an AI draft the staff reviewed.
 *
 * Failures never throw: `error` carries the ready-to-show sentence (the server's 400 / 409 / 503
 * texts verbatim). Single-flight per kind: a second add/generate while one runs is ignored.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { scenarioNow } from '@/core/clock'
import { useOptionalSession } from '@/core/auth/session'
import { useOptionalExerciseContext } from '@/core/exerciseContext/exerciseContext'
import { buildAndEmit } from '@/core/telemetry'
import { wallClockNowIso } from '@/core/time/wallClock'
import { useStaffDisplayName } from '@/features/staffAccount/hooks/useStaffProfile'
import {
  resolveMockControllerIdentity,
  resolveSessionControllerIdentity,
} from '../identity/controllerIdentity'
import {
  addPersonaHistory,
  deletePersonaHistoryPost,
  generatePersonaHistory,
  listPersonaHistory,
  PERSONA_HISTORY_TEXT,
  type GenerateHistoryRequest,
  type GenerateHistoryResult,
  type HistoryContext,
  type HistoryItemInput,
  type HistoryPost,
} from '../services/personaHistoryService'
import { invalidatePersonas } from '@/features/personas/personaService'
import { isBuildOrStaged } from '@/features/planner/seedFromCast'
import { toPersonaEditError } from './personaEditService'

export interface UsePersonaHistoryResult {
  /** True while the exercise is in build or staged (the only time history can be added). */
  readonly available: boolean
  /** The reason to show when not `available`, in words; `undefined` when available. */
  readonly unavailableReason: string | undefined
  /** The persona's existing history posts, newest first. */
  readonly posts: readonly HistoryPost[]
  readonly loading: boolean
  /** The last failure's sentence (verbatim for a 400 / 409 / 503), or `undefined`. */
  readonly error: string | undefined
  readonly clearError: () => void
  /** A list-level, non-failure notice (a delete that found the post already gone). */
  readonly notice: string | undefined
  /** Adds the items; `true` when the server accepted them all. `generated`: reviewed AI drafts. */
  readonly add: (items: readonly HistoryItemInput[], generated: boolean) => Promise<boolean>
  /** Asks for drafts; `undefined` on failure (see `error`). Nothing is saved. */
  readonly generate: (request: GenerateHistoryRequest) => Promise<GenerateHistoryResult | undefined>
  /**
   * Deletes one setup post; resolves with the failure sentence, or `undefined` on success. A 404
   * (already gone / not this persona's) is NOT a row failure: the row is dropped, the list is
   * re-read and `notice` carries the sentence, so it shows even though the row unmounts.
   */
  readonly remove: (postId: string) => Promise<string | undefined>
  /** Re-reads the list. */
  readonly refresh: () => void
  readonly busy: boolean
  readonly generating: boolean
}

/** For a participant's own account (#1102): who it is, and whether the author ticked "post as". */
export interface ParticipantAccountGate {
  readonly displayName: string
  readonly confirmed: boolean
}

export function usePersonaHistory(
  personaId: string,
  participantAccount?: ParticipantAccountGate,
): UsePersonaHistoryResult {
  const scope = useOptionalExerciseContext()
  const session = useOptionalSession()
  const displayName = useStaffDisplayName()
  const exerciseId = scope?.exerciseId
  const timeZone = scope?.timeZone
  const status = scope?.status
  const identity = useMemo(
    () =>
      resolveSessionControllerIdentity(session, displayName)
      ?? (exerciseId !== undefined ? resolveMockControllerIdentity(exerciseId) : null),
    [session, displayName, exerciseId],
  )

  const available = isBuildOrStaged(status)
  const [posts, setPosts] = useState<readonly HistoryPost[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | undefined>(undefined)
  const [notice, setNotice] = useState<string | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [version, setVersion] = useState(0)
  const addingRef = useRef(false)
  const generatingRef = useRef(false)

  useEffect(() => {
    let cancelled = false
    listPersonaHistory(personaId).then(
      list => {
        if (cancelled) return
        setPosts(list)
        setLoading(false)
      },
      (failure: unknown) => {
        if (cancelled) return
        setError(toPersonaEditError(failure).message)
        setLoading(false)
      },
    )
    return () => {
      cancelled = true
    }
  }, [personaId, version])

  const context = useMemo<HistoryContext | undefined>(
    () =>
      exerciseId !== undefined && timeZone !== undefined && identity !== null
        ? { exerciseId, timeZone, actingHumanId: identity.actingHumanId }
        : undefined,
    [exerciseId, timeZone, identity],
  )

  const refresh = useCallback(() => setVersion(current => current + 1), [])
  const clearError = useCallback(() => setError(undefined), [])

  /** One `steering_action` for this persona (XC-004); never throws. No context -> nothing. */
  const emitSteering = useCallback(
    (payload: Record<string, string | number | boolean>) => {
      if (context === undefined) return
      try {
        buildAndEmit({
          exerciseId: context.exerciseId,
          eventType: 'steering_action',
          channel: 'system',
          actor: {
            kind: 'system',
            actingHumanId: context.actingHumanId,
            role: identity?.role ?? 'controller',
          },
          wallClockTime: wallClockNowIso(),
          scenarioTime: scenarioNow().toISOString(),
          timeZone: context.timeZone,
          target: { entityType: 'persona', entityId: personaId },
          payload,
        })
      } catch (failure) {
        console.error('usePersonaHistory: telemetry failed', failure)
      }
    },
    [context, identity, personaId],
  )

  const add = useCallback(
    async (items: readonly HistoryItemInput[], generated: boolean): Promise<boolean> => {
      if (addingRef.current) return false
      setNotice(undefined)
      if (context === undefined) {
        setError(PERSONA_HISTORY_TEXT.noContext)
        return false
      }
      if (participantAccount !== undefined && !participantAccount.confirmed) {
        setError(`Confirm that you mean to post as ${participantAccount.displayName}.`)
        return false
      }
      addingRef.current = true
      setBusy(true)
      setError(undefined)
      try {
        const created = await addPersonaHistory(
          personaId, items, context, participantAccount !== undefined,
        )
        emitSteering({ action: 'persona_history_add', count: created.length, generated })
        refresh()
        return true
      } catch (failure) {
        const refusal = toPersonaEditError(failure)
        setError(refusal.message)
        // A participant may have been given this persona since the list was read.
        if (refusal.status === 409) invalidatePersonas()
        return false
      } finally {
        addingRef.current = false
        setBusy(false)
      }
    },
    [personaId, context, emitSteering, refresh, participantAccount],
  )

  const generate = useCallback(
    async (request: GenerateHistoryRequest): Promise<GenerateHistoryResult | undefined> => {
      if (generatingRef.current) return undefined
      if (context === undefined) {
        setError(PERSONA_HISTORY_TEXT.noContext)
        return undefined
      }
      generatingRef.current = true
      setGenerating(true)
      setError(undefined)
      try {
        return await generatePersonaHistory(personaId, request, context)
      } catch (failure) {
        setError(toPersonaEditError(failure).message)
        return undefined
      } finally {
        generatingRef.current = false
        setGenerating(false)
      }
    },
    [personaId, context],
  )

  const remove = useCallback(
    async (postId: string): Promise<string | undefined> => {
      setNotice(undefined)
      try {
        await deletePersonaHistoryPost(personaId, postId)
        setPosts(current => current.filter(post => post.id !== postId))
        emitSteering({ action: 'persona_history_delete', count: 1 })
        return undefined
      } catch (failure) {
        const refusal = toPersonaEditError(failure)
        if (refusal.status === 404) {
          // Already gone (or not this persona's): drop the row, re-read the list and report it at
          // list level (the row is unmounting, so it cannot show the sentence itself).
          setPosts(current => current.filter(post => post.id !== postId))
          setNotice(refusal.message)
          refresh()
          return undefined
        }
        return refusal.message
      }
    },
    [personaId, emitSteering, refresh],
  )

  return {
    available,
    unavailableReason: available ? undefined : PERSONA_HISTORY_TEXT.lifecycle,
    posts,
    loading,
    error,
    clearError,
    notice,
    add,
    generate,
    remove,
    refresh,
    busy,
    generating,
  }
}
