/**
 * features/portal/alerts — PC-5 `alerts/` (exercise-portal stories 13 and 14):
 * the world-state mood frame and the masthead's alerts entry. Story 17 mounts
 * both; see `WorldStateFrame.tsx` for the composition it expects. The alert bar
 * itself is the shell's, never the portal's.
 */

export { AlertsEntry } from './AlertsEntry'
export { WorldStateFrame } from './WorldStateFrame'
export type { WorldStateFrameProps } from './WorldStateFrame'
export { usePortalWorldState } from './usePortalWorldState'
export { PORTAL_WORLD_STATES, worldStateFor } from './worldState'
export type { PortalWorldState } from './worldState'
