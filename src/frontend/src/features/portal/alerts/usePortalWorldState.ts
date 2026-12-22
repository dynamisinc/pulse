/**
 * features/portal/alerts/usePortalWorldState.ts
 * ---------------------------------------------------------------------------
 * The portal's live world state (exercise-portal story 13, #777): the highest
 * active severity of the shell's `useActiveAlerts()` (read-only; the alert bar
 * owns the push subscription).
 * Each `AlertsChanged` frame replaces the whole set, so a reconnecting client
 * converges and the state returns to `normal` when the last alert clears or
 * expires. No severity is remembered here.
 *
 * World: participant. Data only.
 */

import { useActiveAlerts } from '@/features/participant-shell/components/AlertBar/useActiveAlerts'
import { worldStateFor, type PortalWorldState } from './worldState'

export function usePortalWorldState(): PortalWorldState {
  return worldStateFor(useActiveAlerts())
}
