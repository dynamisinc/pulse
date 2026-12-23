/**
 * features/portal/hooks/usePortalViewTelemetry.ts
 * ---------------------------------------------------------------------------
 * PC-6 `portal_view` (exercise-portal story 17, #781; XC-004): ONE per session.
 * The set of who has been counted lives at module level, so remounting the
 * portal (a channel switch and back, StrictMode's double effect) emits nothing
 * more; a session reset (sign-out, any sign-in) clears it.
 *
 *  - A participant: `actor.kind 'participant'`, their account, and
 *    `actingHumanId`, the human behind a shared org account (COR-018). The
 *    server stamps both from the session again.
 *  - A read-only session (COR-015): `actor.kind 'system'` with the session
 *    identity in `sessionId`, the same attribution the content views use.
 *  - `target { entityType: 'portal' }`, no entity id, no payload (PC-6).
 *  - Scenario time from the exercise clock (COR-053) plus the envelope's wall
 *    clock, which is telemetry only.
 *
 * World: participant. No UI.
 */

import { useEffect } from 'react'
import { useSession } from '@/core/auth'
import { registerSessionReset } from '@/core/auth/sessionReset'
import { scenarioNow } from '@/core/clock'
import { useExerciseContext } from '@/core/exerciseContext'
import { buildAndEmit } from '@/core/telemetry'
import { wallClockNowIso } from '@/core/time/wallClock'

const viewed = new Set<string>()

/** Forgets who has been counted (a session reset; also for tests). */
export function resetPortalViewTelemetry(): void {
  viewed.clear()
}

registerSessionReset(resetPortalViewTelemetry, import.meta.hot)

export function usePortalViewTelemetry(): void {
  const { exerciseId, timeZone } = useExerciseContext()
  const { accountId, actingHumanId, isReadOnly } = useSession()

  useEffect(() => {
    const key = `${exerciseId}|${accountId}`
    if (viewed.has(key)) return
    viewed.add(key)
    buildAndEmit({
      exerciseId,
      eventType: 'portal_view',
      channel: 'portal',
      actor: isReadOnly
        ? { kind: 'system', sessionId: accountId }
        : { kind: 'participant', participantId: accountId, actingHumanId },
      wallClockTime: wallClockNowIso(),
      scenarioTime: scenarioNow().toISOString(),
      timeZone,
      target: { entityType: 'portal' },
    })
  }, [exerciseId, timeZone, accountId, actingHumanId, isReadOnly])
}
