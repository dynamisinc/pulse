# `features/exerciseLifecycleAdmin` — org-tier exercise administration

**World:** STAFF (COBRA). **Epic:** E1. **Stories:** `docs/features/exercise-lifecycle-admin/`
(`01-exercise-creation`, `02-exercise-list-management`, `03-orgadmin-surface-family`).
**Requirements:** COR-074, COR-075, COR-076.

This is the surface that closed the original gap: **before it, nothing in the UI could create or
manage an exercise.** The only thing that made an `Exercise` row was `POST /api/ops/bootstrap-
exercise`, a deployment-secret-gated seam whose own doc comment says it must not be reachable in a
customer-facing deployment.

## The tier — read this before adding an endpoint

Every other staff read in the app is `/api/staff/*` and is scoped to the ONE server-resolved
exercise. These are `/api/org/*` and span the caller's **customer tenant**:

| Route | Who | This feature |
|---|---|---|
| `POST /api/org/exercises` | `planner`, `orgAdmin` or `controller` | `createOrgExercise()` |
| `GET /api/org/exercises` | `planner`, `orgAdmin` or `controller` | `getOrgExercises()` |
| `GET /api/org/staff-assignments` | `orgAdmin` **alone** | **not consumed yet** — see below |
| `PATCH /api/org/exercises/{exerciseId}` | `planner`, `orgAdmin` or `controller` | `renameOrgExercise()` (story 22) |
| `POST /api/org/exercises/{exerciseId}/archive` | `planner`, `orgAdmin` or `controller` | `archiveOrgExercise()` (story 22) |
| `POST /api/org/exercises/{exerciseId}/duplicate` | `planner` of it or `orgAdmin` | `duplicateOrgExercise()` (#76): any state; `201` with the new exercise and what was copied |
| `GET`/`POST /api/org/exercises/{exerciseId}/reset` | `planner` of it or `orgAdmin` | `previewOrgExerciseReset()` / `resetOrgExercise()` (#580): staged or completed only, with the typed name; `409` `not-resettable` |
| `POST /api/org/exercises/{exerciseId}/delete` | `planner` of it or `orgAdmin` | `deleteOrgExercise()` (#581): Build and never ran only, with the typed name; `409` `not-deletable` / `signed-in-to-it` |
| `GET`/`PUT /api/org/live-ai` | `orgAdmin` **alone** | `LiveAiPanel` from `features/liveAi` (autonomy-safety story 08) |

**No org route takes an organization id, in a route, query or body.** The tenant is always the
caller's own, resolved server-side. Until demo-feedback story 22 no org route took any parameter at
all; story 22's row actions take an **exercise** id, and only on an explicit server allow-list keyed by (HTTP method, route)
(`ExerciseLifecycleAdminEndpoints.ExerciseIdRoutes`). Every allow-listed route authorizes the id
against the caller's own tenant first and answers another customer's exercise with a bare `404`,
indistinguishable from an id that does not exist (never `403`). The backend pins the list
(`CompositionRootWiringTests.TheOrgTierRoutes_TakeOnlyAllowListedExerciseIds`) and drives every entry
with a foreign-tenant id (`OrgExerciseByIdIsolationTests`). Do not add another by-id org call without
both.

## Layout

```
ExerciseManagementRoute.tsx   the /staff/exercises route element (StaffShellFrame + page)
pages/ExerciseManagementPage  work-area content: heading, create form, list; the 4 read states
components/CreateExerciseForm self-contained; owns the 409 recovery
components/OrgExerciseTable   a real <table>: name / status / web address / created / actions; archived last
components/ExerciseRowActions Rename + Archive per row (story 22); "End the exercise first" when not completed
components/RenameExerciseDialog / ArchiveExerciseDialog   the two row-action dialogs (COBRA)
components/ExerciseStatusBadge icon + word + colour — never colour alone (NFR-001)
hooks/useOrgExercises         React Query read;  key ['org','exercises']
hooks/useCreateExercise       React Query write; invalidates that key on success
hooks/useExerciseRowActions   rename / archive mutations; invalidate the same key + the switcher's;
                              on the ACTIVE exercise also re-resolve the scope (header) and, for a
                              rename, re-read the settings block (its save is a full replace)
services/orgExercisesService  the ONE mock/live flip point + wire validation
types.ts                      OrgExercise / CreateExerciseInput / CreateExerciseResult
```

## Three decisions worth not re-deriving

1. **The 409 is a field error, not a toast.** Hostname uniqueness is global and enforced by the
   database, so "that host is taken" arrives *after* a well-formed submission. The form keeps every
   character the user typed, attaches the message to the hostname field, and moves focus there. A
   toast would evaporate and the natural "clear on settle" implementation would throw the input
   away. A blank hostname cannot 409 (the server allocates one), so recovery is always available.
2. **An unrecognised `status` fails closed per ROW, not per response.** The backend emits an
   unknown lifecycle literal verbatim precisely so the client can refuse it — but refusing the whole
   response would let one odd row blank the organization's entire portfolio on a backend-ahead
   deploy, the exact failure `core/exerciseContext/exerciseContextResolver.ts` warns about. The row
   renders "Unrecognised status (`<literal>`)" with a warning icon instead.
3. **The mock is stateful.** `createOrgExercise` really appends to the mock store, and the mock
   enforces the same 400 (blank name) and 409 (duplicate hostname) the server does. A read-only mock
   would make `POST` a silent no-op that still returned 201 — the mock/live divergence class this
   repo keeps shipping. Mocks are gated through `core/config/mockData`'s `USE_MOCK_DATA`; there is
   no second flag.

## Not built here (deliberate)

- **Row actions beyond rename, archive and delete** (open settings / readiness dashboard). Story
  22 added Rename and Archive (DF-35: archive is `completed → archived` only; other states show the
  button disabled with the visible text "End the exercise first"; archived rows sort last and read
  "Archived"). #581 added Delete (Build rows only). #76 added Duplicate (every row).
  #580 added Restore (archived) and Reset (staged or completed).
- **The org-scoped staff-assignment view** (`GET /api/org/staff-assignments`, story 03 AC2's second
  half). The endpoint exists and is the only one gated on `orgAdmin` alone; no surface consumes it
  yet. **Flagged, not forgotten** — it is what would give `orgAdmin` a second destination and light
  its own launcher.
- **Client telemetry.** Creation's audit event is emitted server-side inside the same unit of work
  as the write. A client emit would double-count and could report a creation the server refused.

## Routing

Registered as ONE entry in `@/features/staff/staffRouteRegistry` (`id: 'exercise-management'`,
`path: '/staff/exercises'`, `group: 'administer'`, `allowedRoles: ['planner', 'orgAdmin',
'controller']` — which mirrors the server's `ExerciseAdministrators` gate exactly).
`isDefaultFor: ['orgAdmin']`: this is the org-admin's home page, and the first surface `orgAdmin` has
ever had (before COR-076, `RoleAwareEntry` fail-closed every org-admin session to `/login`).

## DF-20 — controllers manage exercises too (demo-feedback story 15, 2026-10-15)

Tom's UAT account is a controller; `/staff/exercises` admitted only planner and org admin, so it
silently bounced him to the console. Decision DF-20 widened the gate on **both** sides at once:

- **Server:** `ExerciseAdminRoles.ExerciseAdministrators` is now `planner`, `orgAdmin`,
  `controller`. The endpoint filter and both services' re-checks read that one set, so they cannot
  disagree. A controller who creates an exercise gets a `controller` assignment on it (the
  unchanged "creator's own role" rule). `evaluator` is still `403`.
  `GET /api/org/staff-assignments` is still **org admin only**.
- **Client:** the registry entry admits `controller` (seam S-4). The controller's home stays
  `/staff/console`; Exercise Management appears in its surface launcher.
- **Isolation is unchanged.** Widening the role set did not widen the tenant bound: no id in an org
  route, the tenant only from the server session, nothing across customers — the backend suites
  carry a controller case for create and list in a second tenant.

A role still not admitted (the evaluator, here) now sees the app-shell's COBRA not-allowed page
("You need the planner, org admin or controller role to open Exercise Management") instead of a
silent redirect.
