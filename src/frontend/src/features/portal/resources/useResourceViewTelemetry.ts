/**
 * features/portal/resources/useResourceViewTelemetry.ts
 * ---------------------------------------------------------------------------
 * `resource_view` (PC-6, XC-004 v0): one event per session per resource, sent
 * when an opened resource is first VISIBLE (a background tab waits). Follows
 * `useContentViewTelemetry`: a module-level once-guard cleared on session
 * reset; a read-only (shared) session sends no `participantId` and marks the
 * event `sessionLevel` (COR-015); scenario time from the exercise clock, wall
 * time for the envelope only (COR-053); a telemetry failure never reaches the
 * page. World: participant. No UI.
 */

import { useEffect } from 'react'
import { useOptionalSession } from '@/core/auth/session'
import { registerSessionReset } from '@/core/auth/sessionReset'
import { scenarioNow } from '@/core/clock'
import { useOptionalExerciseContext } from '@/core/exerciseContext'
import { buildAndEmit } from '@/core/telemetry'
import { wallClockNowIso } from '@/core/time/wallClock'

const viewedKeys = new Set<string>()

/** Forgets which resources were viewed (a session reset; also for tests). */
export function resetResourceViewTelemetry(): void {
  viewedKeys.clear()
}

registerSessionReset(resetResourceViewTelemetry, import.meta.hot ?? undefined)

/** Emits `resource_view` for `resourceId` (`undefined` while nothing is shown). */
export function useResourceViewTelemetry(resourceId: string | undefined): void {
  const session = useOptionalSession()
  const exercise = useOptionalExerciseContext()
  const accountId = session?.accountId
  const isReadOnly = session?.isReadOnly === true
  const exerciseId = exercise?.exerciseId
  const timeZone = exercise?.timeZone

  useEffect(() => {
    if (
      resourceId === undefined || accountId === undefined
      || exerciseId === undefined || timeZone === undefined
    ) return undefined

    const send = (): void => {
      if (document.visibilityState === 'hidden') return
      const key = `${exerciseId}|${accountId}|${resourceId}`
      if (viewedKeys.has(key)) return
      viewedKeys.add(key)
      try {
        buildAndEmit({
          exerciseId,
          eventType: 'resource_view',
          channel: 'portal',
          actor: isReadOnly
            ? { kind: 'system', sessionId: accountId }
            : { kind: 'participant', participantId: accountId },
          wallClockTime: wallClockNowIso(),
          scenarioTime: scenarioNow().toISOString(),
          timeZone,
          target: { entityType: 'portal_resource', entityId: resourceId },
          ...(isReadOnly ? { payload: { sessionLevel: true } } : {}),
        })
      } catch {
        // Best-effort: telemetry never surfaces to the reader.
      }
    }

    send()
    document.addEventListener('visibilitychange', send)
    return () => document.removeEventListener('visibilitychange', send)
  }, [resourceId, accountId, isReadOnly, exerciseId, timeZone])
}
