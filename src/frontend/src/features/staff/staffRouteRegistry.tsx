/**
 * features/staff/staffRouteRegistry.tsx
 * ---------------------------------------------------------------------------
 * THE STAFF ROUTE REGISTRY — the ONE place a staff surface is declared.
 *
 * ## How to add a staff surface (the whole procedure)
 *  1. Build the surface's route composition in ITS OWN feature and export it
 *     (e.g. `features/inject-queue/InjectQueueRoute.tsx` → the feature barrel).
 *     It owns its provider stack and mounts its own `StaffShellFrame` (COBRA).
 *  2. Add ONE entry to `STAFF_ROUTE_REGISTRY` below.
 *  3. There is no step 3. Routing, deep-linking, role gating, the unknown-path
 *     fallback and (later) launcher placement all follow from the entry.
 *
 * ~40 surfaces are planned this way — build workspace, readiness dashboard,
 * inject queue, monitoring board, timeline explorer, replay player, metrics,
 * AAR export, persona library, tuning, participant admin, exercise management —
 * so the cost of adding the 41st must stay one entry.
 *
 * ## Rules the entries must satisfy (all asserted by `staffRouteRegistry.test.tsx`)
 *  - `id` and `path` are unique; `path` starts with `/staff/`;
 *  - no entry claims `/staff/login` — the root router matches that pre-auth
 *    route first, so such an entry would be dead code;
 *  - `isDefaultFor ⊆ allowedRoles`, and each staff role is the default of at
 *    most one entry AND at least one entry (a role with no default has no home
 *    page and fails closed to `/login`);
 *  - `allowedRoles` is the ONLY role gate. Do not add a second visibility check in a
 *    launcher or a surface — it will drift from routing;
 *  - a surface that belongs to a channel is named in `CHANNEL_ROUTE_IDS`, and the build leaves it
 *    out while that channel is not offered (`core/config/offeredFeatures`, #936).
 *
 * ## `allowedRoles` includes `orgAdmin` (COR-076)
 * The four roles that may appear in `allowedRoles` are controller, evaluator,
 * planner and — since the org-admin surface family landed — `orgAdmin`. That is
 * `StaffSurfaceRole`, which is deliberately NOT the same set as `core/auth`'s
 * `STAFF_ROLES`: org administration is its own authorization family but renders
 * in the same COBRA staff world, so its surfaces are ordinary registry entries.
 * See `app-shell/staffRouting.ts`'s `StaffSurfaceRole` for the full argument.
 * Whatever an entry names here must mirror what the SERVER's gate admits — a
 * role listed here that the API 403s gets a surface that cannot load.
 *
 * ## Two worlds (D0 §2)
 * STAFF world. Every element here is a COBRA surface. This file is imported ONLY
 * by the composition root, which injects it into `RoleAwareEntry`; that entry
 * consults the registry only AFTER the resolved role is a staff role, so no
 * participant path can reach any of it (COR-004/XC-002). Nothing here is, or may
 * become, a participant route table.
 *
 * ## Scenario time
 * No timestamps are rendered here — labels and descriptions only. The surfaces
 * themselves own their time rendering (staff surfaces show dual time; the
 * COR-053 scenario-time-only rule binds the participant world).
 */

import {
  faAddressBook, // #574
  faClipboardCheck,
  faClockRotateLeft, // weather 12
  faComments, // direct messages 05
  faFilePdf,
  faFolderOpen,
  faGear,
  faIdCard,
  faMapLocationDot, // weather 13
  faNewspaper,
  faRankingStar, // portal 22
  faSliders,
  faTableCellsLarge, // portal 16
  faStamp, // press 14
  faUsers,
} from '@fortawesome/free-solid-svg-icons'
import type { StaffRouteRegistry } from '@/features/app-shell'
import { StaffDmListingProbe } from '@/features/controller/directMessages/StaffDmListingProbe'
import { CONTENT_AUTHORING_ROUTE } from '@/features/controller/content/routeMeta'
import { PERSONA_LIBRARY_PATH } from '@/features/personaLibrary/paths'
import {
  ContentAuthoringRoute,
  ControllerConsoleRoute,
  DirectMessagesRoute,
  EvaluatorDashboardRoute,
  ExerciseManagementRoute,
  ExerciseReportPage,
  OrgDirectoryRoute,
  ParticipantAdminSurface,
  PersonaLibraryRoute,
  PlannerWorkspaceRoute,
  PortalSetupRoute,
  PressApprovalRoute,
  TopStoriesBoardRoute,
  WeatherTimelineRoute, // weather 12
  WeatherZoneAdminRoute,
} from './staffSurfaces'
import { USE_MOCK_DATA } from '@/core/config/mockData'
import { isChannelOffered } from '@/core/config/offeredFeatures'

/**
 * The declared staff surfaces, in launcher/registry order.
 *
 * `as const satisfies` (rather than a plain annotation) type-checks every field
 * against `StaffRouteEntry` while keeping the literal `id`s inferable, which is
 * what makes {@link StaffRouteId} a useful union. The literal types stay INSIDE
 * this module: the exported {@link STAFF_ROUTE_REGISTRY} is widened to the
 * contract type, because a consumer calling e.g. `entry.allowedRoles.includes
 * (role)` against a union of literal tuples gets a `never` parameter.
 */
const REGISTRY_TABLE = [
  {
    id: 'planner-workspace',
    path: '/staff/plan',
    label: 'Exercise Settings',
    icon: faGear,
    element: <PlannerWorkspaceRoute />,
    preload: PlannerWorkspaceRoute.preload,
    allowedRoles: ['planner'],
    isDefaultFor: ['planner'],
    group: 'plan',
    description: 'Configure the exercise: identity, schedule, channels, theming and chrome.',
  },
  {
    id: 'controller-console',
    path: '/staff/console',
    label: 'Controller Console',
    icon: faSliders,
    element: <ControllerConsoleRoute />,
    preload: ControllerConsoleRoute.preload,
    // Seam S-3 (demo-feedback DF-14): evaluators may open the console READ-ONLY. Story 11's
    // `useCanControl()` removes every write control for them; the console is still nobody's
    // home page for the controller AND the evaluator: the read-only console is the evaluator's
    // real tool (the mock Evaluator Dashboard is dev/mock-only). The API lets an
    // evaluator read every console endpoint; the server enforces every write through the
    // role-matrix filters (`Features/Identity/RoleMatrix/*`, `LeadControllerRaiseFilter`,
    // write-time lead checks), and the UI gates only mirror it.
    // Planners (identity-auth-roles/17, Tom 2026-10-17) enter to author injects/personas and to
    // post/pin in build; every controller-only and lead-only control is gated by `can()` and fails
    // closed, and the server role matrix refuses those routes for planners.
    allowedRoles: ['controller', 'evaluator', 'planner'],
    isDefaultFor: ['controller', 'evaluator'],
    group: 'conduct',
    description: 'Run the exercise: post as personas, fire injects, pause, and review AI drafts.',
  },
  {
    // Real builds show the live Timeline only (evaluation-timeline 06); mock builds keep every
    // view. Nobody's home page; the evaluator lands on the read-only console.
    id: 'evaluator-dashboard',
    path: '/staff/evaluate',
    label: 'Evaluator Dashboard',
    icon: faClipboardCheck,
    element: <EvaluatorDashboardRoute />,
    preload: EvaluatorDashboardRoute.preload,
    allowedRoles: ['evaluator', 'controller'],
    group: 'evaluate',
    description: 'Read the exercise timeline: what was posted, published, fired and taken down.',
  },
  {
    // SURFACE #4, and the first one TWO roles may open (COR-074/075/076).
    //
    // `allowedRoles` mirrors the server's `ExerciseAdminRoles.ExerciseAdministrators`
    // gate EXACTLY — planner, org-admin or (DF-20) controller. Widening it beyond
    // the server would not grant anything (the endpoints 403), it would just show
    // a surface that fails; narrowing it would hide a surface its holder is
    // entitled to.
    //
    // `isDefaultFor: ['orgAdmin']` is what finally gives the org-admin family a
    // home page. Until COR-076, `RoleAwareEntry` fail-closed EVERY org-admin
    // session to `/login`; a role with no default here would put it straight
    // back there. The planner keeps `/staff/plan` as their default and gains
    // this as a second destination — which is also what takes `SurfaceLauncher`
    // out of its permanent single-surface degrade.
    id: 'exercise-management',
    path: '/staff/exercises',
    label: 'Exercise Management',
    icon: faFolderOpen,
    element: <ExerciseManagementRoute />,
    preload: ExerciseManagementRoute.preload,
    // Seam S-4 (demo-feedback DF-20, Tom 10/15): controllers list and create exercises too.
    // Story 15 widens the server's `ExerciseAdminRoles.ExerciseAdministrators` to match.
    allowedRoles: ['planner', 'orgAdmin', 'controller'],
    isDefaultFor: ['orgAdmin'],
    group: 'administer',
    description: 'See every exercise your organization owns. Org admins create them here.',
  },
  {
    // SURFACE #5 (easy-login, Gate-2 W-3): the roster, "Today's word" and the printable
    // card sheet. It was built and tested but UNREACHABLE until this entry existed.
    //
    // `allowedRoles` mirrors the server gate for the roster / day-word / cards endpoints
    // exactly: `controller` OR `planner` assigned to the exercise. An evaluator or an
    // org-admin would get a 403 on every call, so the surface is simply not offered
    // (a typed URL shows the "not allowed" page, like any other gated path; DF-20).
    //
    // No `isDefaultFor`: it is nobody's home page. The planner and controller keep
    // `/staff/plan` and `/staff/console`; they gain this as a second destination
    // under Administer in the surface launcher.
    //
    // `element` is `ParticipantAdminSurface`, NOT `ParticipantAdminRoute`: the surface
    // is the route with the day-word and print-cards slots composed in. The bare route
    // renders the roster alone (see `participantAdmin/ParticipantAdminSurface.tsx`).
    id: 'participant-admin',
    path: '/staff/participant-admin',
    label: 'Participants',
    icon: faUsers,
    element: <ParticipantAdminSurface />,
    preload: ParticipantAdminSurface.preload,
    allowedRoles: ['planner', 'controller'],
    group: 'administer',
    description: 'Who can sign in: the roster, personal links, today\'s word and printable cards.',
  },
  { // Direct messages (story 05): controllers send, evaluators read (the server's staff DM gates).
    // Left out while not offered; the launcher also asks the server (`availability`).
    id: 'direct-messages',
    path: '/staff/messages',
    label: 'Direct messages',
    icon: faComments,
    element: <DirectMessagesRoute />,
    preload: DirectMessagesRoute.preload,
    availability: StaffDmListingProbe,
    allowedRoles: ['controller', 'evaluator'],
    group: 'conduct',
    description: 'Read direct messages and answer them as a persona.',
  },
  {
    // SURFACE #6 (demo-feedback 29, #550): the printable exercise report, opened in the SAME tab
    // by the console's "Exercise report" button (a new tab would have no staff session, CR-001).
    // `allowedRoles` matches the console's exactly: every role that can open the console sees
    // the button, so a role missing here would get "Not allowed" from a control it was shown
    // (#937, planners). The server's report gate already admits any staff role assigned to the
    // exercise. A printed document: the page mounts its own COBRA toolbar and a neutral sheet
    // in a portal, so there is no StaffShellFrame here. Nobody's home page.
    id: 'exercise-report',
    path: '/staff/console/report',
    label: 'Exercise Report',
    icon: faFilePdf,
    element: <ExerciseReportPage />,
    preload: ExerciseReportPage.preload,
    allowedRoles: ['controller', 'evaluator', 'planner'],
    group: 'conduct',
    description: 'A printable record of the posts, metrics and charts, to save as a PDF.',
  },
  {
    // SURFACE #7 (channels-foundation 17, #713): staff authoring for channel content (news, press,
    // weather). Its id, path, label, roles, group and description come from the feature's
    // `CONTENT_AUTHORING_ROUTE`, because the run sheet's Preview link builds its URL from the same
    // object: `channel-content` at `/staff/content`, group `conduct`.
    //
    // `allowedRoles` (controller, evaluator, planner) mirrors the server's READ gate for
    // `/api/content-items*` (`EngineCockpitStaffAuthorizationFilter`: any staff assigned to the
    // exercise). Every mutation is a planner's or controller's in `build` and
    // a controller's after that (`ChannelContentRoleFilter`); the page shows no mutating control
    // without `useCanWriteChannelContent()`, so an evaluator gets the list and the preview. An org admin is
    // not assigned to an exercise and would get a 403, so the surface is not offered. Nobody's
    // home page.
    ...CONTENT_AUTHORING_ROUTE,
    icon: faNewspaper,
    element: <ContentAuthoringRoute />,
    preload: ContentAuthoringRoute.preload,
  },
  {
    // SURFACE #8 (weather 13, #764): the exercise's weather zones (named counties and cities a
    // product or forecast is issued for). An exercise starts with none, and the product and
    // forecast editors cannot author without one; their "Add a zone first" prompt opens the same
    // panel in a dialog. `allowedRoles` mirrors the server's READ gate for
    // `GET /api/weather/zones/staff`
    // (`EngineCockpitStaffAuthorizationFilter`: any staff assigned to the exercise). Every write is
    // behind `ChannelContentRoleFilter` on the server and the panel shows no mutating control
    // without `useCanWriteChannelContent()`. Nobody's home page.
    id: 'weather-zones',
    path: '/staff/weather-zones',
    label: 'Weather Zones',
    icon: faMapLocationDot,
    element: <WeatherZoneAdminRoute />,
    preload: WeatherZoneAdminRoute.preload,
    allowedRoles: ['controller', 'evaluator', 'planner'],
    group: 'conduct',
    description: 'Add, rename, reorder and remove the zones weather products are issued for.',
  },
  { // weather 12 (#763): read by any assigned staff role; writes follow `useCanWriteChannelContent()`
    id: 'weather-timeline',
    path: '/staff/weather-timeline',
    label: 'Weather timeline',
    icon: faClockRotateLeft,
    element: <WeatherTimelineRoute />,
    preload: WeatherTimelineRoute.preload,
    allowedRoles: ['controller', 'evaluator', 'planner'],
    group: 'conduct',
    description: 'See what weather plays out in each zone, and when.',
  },
  {
    // SURFACE #10 (press-room 14, #750): the press approval-gate settings. Listed only while the
    // Press channel is offered (see `buildStaffRouteRegistry`). `allowedRoles` mirrors story 06's
    // `GET /api/press/settings` (controller, planner, evaluator); only a controller may PUT, and
    // the others get the view-only rendering. Nobody's home page.
    id: 'press-approval',
    path: '/staff/press-approval',
    label: 'Press Approval',
    icon: faStamp,
    element: <PressApprovalRoute />,
    preload: PressApprovalRoute.preload,
    allowedRoles: ['controller', 'evaluator', 'planner'],
    group: 'conduct',
    description: 'Whether participant press releases need approval, and who approves them.',
  },
  { // #574 org people directory (org admin only)
    id: 'org-people-directory',
    path: '/staff/people',
    label: 'People',
    icon: faAddressBook,
    element: <OrgDirectoryRoute />,
    preload: OrgDirectoryRoute.preload,
    allowedRoles: ['orgAdmin'],
    group: 'administer',
    description: 'See your organization\'s people, grant org admin, disable and reset passwords.',
  },
  {
    // SURFACE #9 (persona-management 01, #53): the org's persona-template library. READ is any
    // live staff session of the org, so every staff role (and org admin) may open it; WRITE
    // (create / edit / clone / archive / restore) is an org admin or a planner assigned to any
    // exercise of the org, enforced by the server (the page offers the controls per
    // `useCanWriteLibrary` and shows the 403 as copy). Nobody's home page.
    id: 'persona-library',
    path: PERSONA_LIBRARY_PATH,
    label: 'Persona Library',
    icon: faIdCard,
    element: <PersonaLibraryRoute />,
    preload: PersonaLibraryRoute.preload,
    allowedRoles: ['planner', 'controller', 'evaluator', 'orgAdmin'],
    group: 'administer',
    description: 'Reusable persona templates: create, edit, clone and archive the accounts you cast.',
  },
  // SURFACE (exercise-portal 16, #780): the portal's masthead, modules and Resources shelf.
  // Declared only while the Portal channel is offered (`core/config/offeredFeatures`, #936): the
  // launcher is built from this table, so a hidden Portal means no nav item. `allowedRoles` mirrors
  // the server's write gate (`ExerciseRoleFilter.PlannerOrController` on 03 and 04). Nobody's home
  // page.
  ...(isChannelOffered('portal')
    ? [{
      id: 'portal-setup',
      path: '/staff/portal-setup',
      label: 'Portal Setup',
      icon: faTableCellsLarge,
      element: <PortalSetupRoute />,
      preload: PortalSetupRoute.preload,
      allowedRoles: ['controller', 'planner'],
      group: 'plan',
      description: 'Set the portal\'s masthead, modules and resources.',
    } as const]
    : []),
  // SURFACE #10 (exercise-portal 22, #785): order the portal's Top Stories. Declared only while the
  // Portal channel is offered (`core/config/offeredFeatures`, #936): the launcher is built from
  // this table, so a hidden Portal means no nav item. `featured` writes are behind the server's
  // `ChannelContentRoleFilter`; a planner gets the board read-only once the exercise is staged. Nobody's home page.
  ...(isChannelOffered('portal')
    ? [{
      id: 'top-stories-board',
      path: '/staff/top-stories',
      label: 'Top Stories',
      icon: faRankingStar,
      element: <TopStoriesBoardRoute />,
      preload: TopStoriesBoardRoute.preload,
      allowedRoles: ['controller', 'planner'],
      group: 'conduct',
      description: 'See what the portal leads with, and pin or reorder news stories.',
    } as const]
    : []),
] as const satisfies StaffRouteRegistry

/** The literal ids in the registry — usable as a telemetry/launcher key type. */
export type StaffRouteId = (typeof REGISTRY_TABLE)[number]['id']

/**
 * Surfaces that run on canned data only. They are declared above like any other entry but are
 * left out of a real (non-mock) build, so the launcher never offers them and a typed URL falls
 * through to the unknown-path redirect to the role's default surface.
 */
// Empty on purpose: no surface is mock-only today. Kept (with its filter below) for the next one.
const MOCK_ONLY_ROUTE_IDS: readonly string[] = []

/** Surfaces that belong to a channel, left out while that channel is switched out of staff UI. */
const CHANNEL_ROUTE_IDS: Partial<Record<StaffRouteId, string>> = {
  'press-approval': 'press',
  'weather-zones': 'weather',
  'weather-timeline': 'weather',
  'direct-messages': 'direct-messages',
}

/**
 * The registry for a build: every entry in mock mode, minus the mock-only ones otherwise, and
 * minus the surfaces of a channel that is not offered (#936, `core/config/offeredFeatures`).
 */
export function buildStaffRouteRegistry(useMockData: boolean): StaffRouteRegistry {
  return REGISTRY_TABLE.filter(entry => {
    const channel = CHANNEL_ROUTE_IDS[entry.id]
    if (channel !== undefined && !isChannelOffered(channel)) return false
    return useMockData || !MOCK_ONLY_ROUTE_IDS.includes(entry.id)
  })
}

/**
 * The registry as consumers see it: the widened contract type. BUILD-DEPENDENT: it is
 * `buildStaffRouteRegistry(USE_MOCK_DATA)`, so mock-only surfaces exist in mock/dev builds only.
 */
export const STAFF_ROUTE_REGISTRY: StaffRouteRegistry = buildStaffRouteRegistry(USE_MOCK_DATA)
