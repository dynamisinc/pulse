/**
 * features/staff/staffSurfaces.ts
 * ---------------------------------------------------------------------------
 * The staff surfaces, each in its own code file that is fetched when the surface is opened.
 * The staff consoles are most of the app's code, and a participant's phone must not download
 * them (NFR-002).
 *
 * Add a new surface here, then use it as the `element` of its `staffRouteRegistry` entry.
 * Importing a surface into the registry directly would put it back in everyone's download.
 *
 * World: STAFF only.
 */

import { type ComponentType } from 'react'
import { lazySurface } from '@/core/lazy/lazySurface'
import { StaffSurfaceFailed, StaffSurfaceLoading } from './components/StaffSurfaceStates'

const staffSurface = (load: () => Promise<ComponentType>) =>
  lazySurface(load, { Loading: StaffSurfaceLoading, Failed: StaffSurfaceFailed })

export const ControllerConsoleRoute = staffSurface(() =>
  import('@/features/controller').then(m => m.ControllerConsoleRoute))
export const ContentAuthoringRoute = staffSurface(() =>
  import('@/features/controller/content').then(m => m.ContentAuthoringRoute))
export const ExerciseReportPage = staffSurface(() =>
  import('@/features/controller/report').then(m => m.ExerciseReportPage))
export const DirectMessagesRoute = staffSurface(() =>
  import('@/features/controller/directMessages').then(m => m.StaffDirectMessagesRoute))
export const PortalSetupRoute = staffSurface(() =>
  import('@/features/controller/portalSetup').then(m => m.PortalSetupRoute))
export const TopStoriesBoardRoute = staffSurface(() =>
  import('@/features/controller/topStoriesBoard').then(m => m.TopStoriesBoardRoute))
export const PressApprovalRoute = staffSurface(() =>
  import('@/features/controller/pressSettings').then(m => m.PressApprovalRoute))
export const EvaluatorDashboardRoute = staffSurface(() =>
  import('@/features/evaluator').then(m => m.EvaluatorDashboardRoute))
export const ExerciseManagementRoute = staffSurface(() =>
  import('@/features/exerciseLifecycleAdmin').then(m => m.ExerciseManagementRoute))
export const OrgDirectoryRoute = staffSurface(() =>
  import('@/features/orgDirectory').then(m => m.OrgDirectoryRoute))
export const ParticipantAdminSurface = staffSurface(() =>
  import('@/features/participantAdmin').then(m => m.ParticipantAdminSurface))
export const PersonaLibraryRoute = staffSurface(() =>
  import('@/features/personaLibrary').then(m => m.PersonaLibraryRoute))
export const PlannerWorkspaceRoute = staffSurface(() =>
  import('@/features/planner').then(m => m.PlannerWorkspaceRoute))
export const WeatherTimelineRoute = staffSurface(() =>
  import('@/features/weather/staff/timeline').then(m => m.WeatherTimelineRoute))
export const WeatherZoneAdminRoute = staffSurface(() =>
  import('@/features/weather/staff/zones').then(m => m.WeatherZoneAdminRoute))
