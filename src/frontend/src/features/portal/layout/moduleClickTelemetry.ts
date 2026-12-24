/**
 * features/portal/layout/moduleClickTelemetry.ts
 * ---------------------------------------------------------------------------
 * The live `trackClick` (PC-6 `portal_module_click`, XC-004 v0): exactly one
 * event per call through the caller-safe `buildAndEmit`, attributed to the
 * signed-in participant, stamped with scenario time from the exercise clock
 * (COR-053). Modules never emit it themselves. A link that belongs to no module (the
 * masthead's Alerts entry) reports the same event with a `portal_link` target.
 * World: participant. No UI.
 */

import { useCallback } from 'react'
import { useSession } from '@/core/auth'
import { scenarioNow } from '@/core/clock'
import { useExerciseContext } from '@/core/exerciseContext'
import { buildAndEmit } from '@/core/telemetry'
import { wallClockNowIso } from '@/core/time/wallClock'
import type { PortalLinkId, PortalModuleId } from '../contract'
import type { PortalFrameEnvironment } from './frameEnvironmentContext'
import type { PortalModuleClickTarget } from './types'

type PortalClickTarget =
  | { readonly entityType: 'portal_module', readonly entityId: PortalModuleId }
  | { readonly entityType: 'portal_link', readonly entityId: PortalLinkId }

function usePortalClickEmitter(): (target: PortalClickTarget, contentId?: string) => void {
  const { exerciseId, timeZone } = useExerciseContext()
  const { accountId } = useSession()
  return useCallback((target: PortalClickTarget, contentId?: string) => {
    buildAndEmit({
      exerciseId,
      eventType: 'portal_module_click',
      channel: 'portal',
      actor: { kind: 'participant', participantId: accountId },
      wallClockTime: wallClockNowIso(),
      scenarioTime: scenarioNow().toISOString(),
      timeZone,
      target,
      ...(contentId ? { payload: { contentId } } : {}),
    })
  }, [exerciseId, timeZone, accountId])
}

/** Emits one `portal_module_click` for the signed-in participant (PC-6). */
export function usePortalModuleClickTelemetry(): PortalFrameEnvironment['trackClick'] {
  const emit = usePortalClickEmitter()
  return useCallback((moduleId: PortalModuleId, target?: PortalModuleClickTarget) => {
    emit({ entityType: 'portal_module', entityId: moduleId }, target?.contentId)
  }, [emit])
}

/** Emits one `portal_module_click` for a non-module portal link (PC-6 `portal_link`). */
export function usePortalLinkClickTelemetry(): (linkId: PortalLinkId) => void {
  const emit = usePortalClickEmitter()
  return useCallback(
    (linkId: PortalLinkId) => emit({ entityType: 'portal_link', entityId: linkId }),
    [emit],
  )
}
