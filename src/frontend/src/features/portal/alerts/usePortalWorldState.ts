/**
 * features/portal/alerts/usePortalWorldState.ts
 * ---------------------------------------------------------------------------
 * The portal's live world state (exercise-portal story 13, #777): the highest
 * active severity of the shell's `useAlerts()`, which this consumes unchanged.
 * Each `AlertsChanged` frame replaces the whole set, so a reconnecting client
 * converges and the state returns to `normal` when the last alert clears or
 * expires. No severity is remembered here.
 *
 * World: participant. Data only.
 */

import { useAlerts } from '@/features/participant-shell/components/AlertBar/useAlerts'
import { worldStateFor, type PortalWorldState } from './worldState'

export function usePortalWorldState(): PortalWorldState {
  return worldStateFor(useAlerts())
}
