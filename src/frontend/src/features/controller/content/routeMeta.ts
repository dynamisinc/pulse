/**
 * features/controller/content/routeMeta.ts
 * ---------------------------------------------------------------------------
 * The authoring surface's route metadata: the ONE place its suggested path, id, label and roles
 * live, so the staff route registry entry (orchestrator-owned) and the run sheet's Preview link
 * agree. STAFF world, no UI.
 *
 * `allowedRoles` mirrors the server: the content READS (list, get, preview) are open to any
 * assigned staff role (`EngineCockpitStaffAuthorizationFilter`); every WRITE is controller-only
 * (`EngineCockpitControllerRoleFilter`). So controllers, evaluators and planners may open the
 * surface; only a controller sees any mutating control (`useCanControl()`).
 */

export const CONTENT_AUTHORING_ROUTE = {
  id: 'channel-content',
  path: '/staff/content',
  label: 'Channel content',
  allowedRoles: ['controller', 'evaluator', 'planner'],
  group: 'conduct',
  description: 'Write, schedule, publish and correct news, press and weather content.',
} as const
