/**
 * features/exerciseLifecycleAdmin/services/orgExercisesService.ts
 * ---------------------------------------------------------------------------
 * The ORG-TIER exercise data seam (feature: exercise-lifecycle-admin, stories
 * 01 + 02 — COR-074 / COR-075). Consumes the backend contract built in
 * `Pulse.WebApi/Features/ExerciseLifecycleAdmin/`:
 *
 *   POST /api/org/exercises   { name, hostname?, participantName? }
 *     201 -> { exercise: OrgExerciseDto, assignedRole }
 *     400 -> invalid (e.g. a missing/blank name)
 *     401 -> no authenticated staff session / no resolvable tenant
 *     403 -> an evaluator session (a controller is admitted since DF-20)
 *     409 -> the proposed hostname is already taken (GLOBALLY, across customers)
 *
 *   GET /api/org/exercises
 *     200 -> OrgExerciseDto[]
 *     401 -> no authenticated staff session / no resolvable tenant
 *     403 -> an evaluator session (a controller is admitted since DF-20)
 *
 *   PATCH /api/org/exercises/{exerciseId}          { name }     (story 22)
 *     200 -> OrgExerciseDto (renamed)
 *     400 -> the settings name rule refused the name
 *     404 -> no such exercise in the caller's organization
 *   POST  /api/org/exercises/{exerciseId}/archive               (story 22)
 *     200 -> OrgExerciseDto (archived)
 *     404 -> no such exercise in the caller's organization
 *     409 -> { reason: "not-completed" } (only a completed exercise archives)
 *
 *   POST  /api/org/exercises/{exerciseId}/unarchive             (#580, org admin only)
 *     200 -> OrgExerciseDto (back in the state it was archived from)
 *     404 -> no such exercise in the caller's organization
 *     409 -> { reason: "not-archived" }
 *
 *   GET /api/org/exercise-addresses                             (#679)
 *     200 -> { baseDomain: string | null } (org admin only, like create)
 *
 * ## `/api/org/*`, and ids only where the server allow-lists them
 * Every other staff read in this app is `/api/staff/*` and is scoped to the ONE
 * server-resolved exercise. These span the caller's whole CUSTOMER TENANT, which
 * is why they sit on their own prefix. No call here ever names an ORGANIZATION.
 * The list and create calls take no id at all; the two story-22 row actions take
 * an EXERCISE id, which the server authorizes against the caller's own tenant
 * (another customer's exercise is a 404, indistinguishable from a missing one).
 * The backend pins that list (`ExerciseLifecycleAdminEndpoints.ExerciseIdRoutes`,
 * `TheOrgTierRoutes_TakeOnlyAllowListedExerciseIds`); do not add another by-id
 * call here without it.
 *
 * ## NFR-004 — the server is the sanitizer, and this module renders nothing
 * `name` is free text. It is sanitized ON INGEST server-side (markup STRIPPED,
 * not encoded) and the response echoes the stored value back, which is what the
 * surface renders — as TEXT, through React, never as HTML. There is no
 * client-side HTML sanitizer in this repo and this seam does not need one; what
 * it must never do is start rendering `name` through `dangerouslySetInnerHTML`.
 *
 * ## MOCK SEAM — and why the mock is STATEFUL
 * Mirrors `features/staff/services/staffAssignmentsService.ts`: every request
 * goes through the shared axios client (`@/core/services/api`) so method, URL,
 * base URL and headers match the live call exactly, and mock data is swapped at
 * EXACTLY ONE env-guarded flip point (`USE_MOCK_ORG_EXERCISES = USE_MOCK_DATA`,
 * `@/core/config/mockData`), never per call. A real deploy that omits the flag
 * fails closed (COR-001) rather than serving canned exercises.
 *
 * The canned data lives in a MUTABLE module store rather than a frozen array,
 * because the live behaviour this seam has to reproduce is "create, then the
 * list shows it". A read-only mock would make `POST` a silent no-op that still
 * returned 201 — the exact mock/live divergence class this repo keeps shipping
 * (a switcher landed this same wave whose mock silently did nothing). The mock
 * therefore also enforces the two failures the surface has to handle: a blank
 * name is a 400, and a duplicate hostname is a 409.
 *
 * World: STAFF. Pure data/service module — no UI, no COBRA. Timestamps here are
 * SERVER WALL-CLOCK administrative metadata on a staff surface, exempt from the
 * participant scenario-time rule (COR-053), and never shown in-fiction.
 */

import axios, {
  AxiosError,
  type AxiosAdapter,
  type InternalAxiosRequestConfig,
} from 'axios'
import { api } from '@/core/services/api'
import { USE_MOCK_DATA } from '@/core/config/mockData'
import { isSiteUrl } from '../exerciseAddress'
import type {
  CreateExerciseInput,
  CreateExerciseResult,
  DuplicateExerciseResult,
  ExerciseCopySummary,
  ExerciseResetSummary,
  OrgExercise,
  ResetExerciseResult,
} from '../types'

/** The org-scoped exercise collection, relative to the shared client's `/api` base URL. */
const ORG_EXERCISES_ENDPOINT = '/org/exercises'

/** How this environment addresses new exercises (#679). */
const EXERCISE_ADDRESSES_ENDPOINT = '/org/exercise-addresses'

const HTTP_BAD_REQUEST = 400
const HTTP_NOT_FOUND = 404
const HTTP_CONFLICT = 409
const HTTP_CREATED = 201
const HTTP_NO_CONTENT = 204

/** The server's 409 reason when archive is asked of a not-completed exercise (story 22). */
export const NOT_COMPLETED_REASON = 'not-completed'

/** The server's 409 reason when a restore is asked of an exercise that is not archived. */
export const NOT_ARCHIVED_REASON = 'not-archived'

/** The server's 409 reason when delete is asked of an exercise that is past Build or ever ran. */
export const NOT_DELETABLE_REASON = 'not-deletable'

/** The server's 409 reason when reset is asked of an exercise that is neither staged nor completed. */
export const NOT_RESETTABLE_REASON = 'not-resettable'

/** The server's 409 reason when a reset met something being saved or published at that moment. */
export const EXERCISE_BUSY_REASON = 'busy'

/** The server's 409 reason when the caller's own session is inside the exercise being deleted. */
export const SIGNED_IN_TO_IT_REASON = 'signed-in-to-it'

/** The server's name bound (`ExerciseSettingsFieldRules.MaxNameLength`), mirrored by the mock. */
export const MAX_NAME_LENGTH = 200

/** The by-id org route for one exercise (story 22). The id is URL-encoded; it is never a scope. */
function orgExerciseEndpoint(exerciseId: string): string {
  return `${ORG_EXERCISES_ENDPOINT}/${encodeURIComponent(exerciseId)}`
}

/** Wire shape of one exercise row (`OrgExerciseDto`, verbatim field names). */
interface OrgExerciseBody {
  readonly exerciseId: string
  readonly name: string
  readonly status: string
  readonly hostname?: string | null
  /** #679; absent from an older backend. */
  readonly siteUrl?: string | null
  readonly createdAt?: string | null
  /** WR-005; required by the current backend, accepted absent (older backend). */
  readonly canManage?: boolean
  /** #581; absent from an older backend. */
  readonly hasRun?: boolean
}

/** Wire shape of the creation response (`CreateExerciseResponseDto`). */
interface CreateExerciseResponseBody {
  readonly exercise: OrgExerciseBody
  readonly assignedRole: string
}

/**
 * A transport-agnostic error this seam throws so the surface can render
 * status-aware feedback without coupling itself to axios internals. Mirrors
 * `StaffAssignmentError` (`features/staff`) and `AccountImportError`
 * (`features/planner`).
 *
 * `status` is the HTTP status when the server responded, or `undefined` when
 * the request never reached one (network failure). `serverMessage` is the
 * server's own reason string when it sent one.
 */
export interface OrgExerciseErrorInit {
  readonly status?: number
  readonly serverMessage?: string
  /** The machine-readable `reason` of a 409 body (story 22), when the server sent one. */
  readonly reason?: string
  readonly cause?: unknown
}

export class OrgExerciseError extends Error {
  readonly status?: number
  readonly serverMessage?: string
  readonly reason?: string

  constructor(message: string, init: OrgExerciseErrorInit = {}) {
    super(message)
    this.name = 'OrgExerciseError'
    this.status = init.status
    this.serverMessage = init.serverMessage
    this.reason = init.reason
    if (init.cause !== undefined) {
      this.cause = init.cause
    }
  }
}

/**
 * True when this failure is the RECOVERABLE hostname collision (COR-008): the
 * caller proposed a host another exercise already holds. Named rather than
 * compared inline at the call site so the form's recovery path and this seam's
 * contract cannot drift apart.
 */
export function isHostnameTakenError(error: unknown): boolean {
  return error instanceof OrgExerciseError && error.status === HTTP_CONFLICT
}

/** True when archive was refused because the exercise is not completed (409 `not-completed`). */
export function isNotCompletedError(error: unknown): boolean {
  return error instanceof OrgExerciseError
    && error.status === HTTP_CONFLICT
    && error.reason === NOT_COMPLETED_REASON
}

/** True when a restore was refused because the exercise is not archived (any more). */
export function isNotArchivedError(error: unknown): boolean {
  return error instanceof OrgExerciseError
    && error.status === HTTP_CONFLICT
    && error.reason === NOT_ARCHIVED_REASON
}

/** True when a reset was refused because the exercise is neither staged nor completed (any more). */
export function isNotResettableError(error: unknown): boolean {
  return error instanceof OrgExerciseError
    && error.status === HTTP_CONFLICT
    && error.reason === NOT_RESETTABLE_REASON
}

/** True when no answer, or only a server failure, came back: the change may still have been made. */
export function isOutcomeUnknownError(error: unknown): boolean {
  return error instanceof OrgExerciseError && (error.status === undefined || error.status >= 500)
}

/** True when a reset changed nothing because something of the exercise was in flight. */
export function isExerciseBusyError(error: unknown): boolean {
  return error instanceof OrgExerciseError
    && error.status === HTTP_CONFLICT
    && error.reason === EXERCISE_BUSY_REASON
}

/** True when delete was refused because the exercise is past Build or once ran. */
export function isNotDeletableError(error: unknown): boolean {
  return error instanceof OrgExerciseError
    && error.status === HTTP_CONFLICT
    && error.reason === NOT_DELETABLE_REASON
}

/** True when delete was refused because the caller is signed in to that exercise. */
export function isSignedInToItError(error: unknown): boolean {
  return error instanceof OrgExerciseError
    && error.status === HTTP_CONFLICT
    && error.reason === SIGNED_IN_TO_IT_REASON
}

/** True when the exercise is not in the caller's organization (or no longer exists). */
export function isExerciseNotFoundError(error: unknown): boolean {
  return error instanceof OrgExerciseError && error.status === HTTP_NOT_FOUND
}

// ---------------------------------------------------------------------------
// The mock backend (dev/test only — see USE_MOCK_ORG_EXERCISES)
// ---------------------------------------------------------------------------

/**
 * The seed portfolio. `ex-mock-0001` deliberately matches
 * `core/exerciseContext/exerciseContextResolver.ts`'s `MOCK_EXERCISE_CONTEXT`
 * and `staffAssignmentsService`'s canned assignments, so the exercise a mock
 * session is bound to is a REAL row in this list rather than an orphan.
 *
 * DEMO CONFIG, not product copy. Deleted with the flip point.
 */
const SEED_MOCK_EXERCISES: readonly OrgExerciseBody[] = [
  {
    exerciseId: 'ex-mock-0001',
    name: 'Coastal Surge (Mock Exercise)',
    status: 'live',
    hostname: 'coastal-surge',
    siteUrl: 'https://coastal-surge.pulse.example.com',
    createdAt: '2026-05-11T13:20:00.000Z',
  },
  {
    exerciseId: 'ex-mock-0002',
    name: 'Ridgeline Wildfire TTX',
    status: 'staged',
    hostname: 'ridgeline-wildfire',
    siteUrl: 'https://ridgeline-wildfire.pulse.example.com',
    createdAt: '2026-06-02T09:05:00.000Z',
  },
  {
    exerciseId: 'ex-mock-0003',
    name: 'Harbor Freeze Tabletop',
    status: 'build',
    hasRun: false,
    hostname: 'harbor-freeze',
    siteUrl: 'https://harbor-freeze.pulse.example.com',
    createdAt: '2026-07-19T16:45:00.000Z',
  },
  {
    // A completed run, so the story-22 Archive action is reachable in dev.
    exerciseId: 'ex-mock-0004',
    name: 'Riverbend Flood FSE',
    status: 'completed',
    hostname: 'riverbend-flood',
    siteUrl: 'https://riverbend-flood.pulse.example.com',
    createdAt: '2026-04-02T08:00:00.000Z',
  },
]

/** The mock's mutable store — see the module header for why it is not frozen. */
let mockExercises: OrgExerciseBody[] = [...SEED_MOCK_EXERCISES]

/** Monotonic suffix for server-allocated mock ids/hostnames. */
let mockSequence = SEED_MOCK_EXERCISES.length

/**
 * Restores the mock store to its seed state. DEV/TEST ONLY — nothing in a
 * shipped surface calls this; it exists so a test that exercises the create →
 * list round trip does not leak a row into the next test. Same posture as
 * `core/telemetry`'s `resetTelemetryBuffer`.
 */
export function resetOrgExerciseMocks(): void {
  mockExercises = [...SEED_MOCK_EXERCISES]
  mockSequence = SEED_MOCK_EXERCISES.length
}

/** Mirrors the server's `ExerciseHostName` normalizer closely enough to collide the same way. */
function normalizeHostname(value: string): string {
  return value.trim().toLowerCase()
}

/** Mirrors the server's slug + suffix allocation for a caller who proposes no host. */
function allocateMockHostname(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
  return `${slug.length > 0 ? slug : 'exercise'}-${mockSequence.toString(16).padStart(8, '0')}`
}

function mockError(
  status: number,
  statusText: string,
  message: string,
  config: InternalAxiosRequestConfig,
  data: unknown = { message },
): AxiosError {
  return new AxiosError(
    message,
    undefined,
    config,
    undefined,
    { status, statusText, data, headers: {}, config },
  )
}

/** The mock environment's base domain. `example.com` is reserved, so a mock link reaches nobody. */
const MOCK_BASE_DOMAIN = 'pulse.example.com'

/** `GET /api/org/exercise-addresses`. */
const addressesMockAdapter: AxiosAdapter = config => mockOk({ baseDomain: MOCK_BASE_DOMAIN }, config)

/** Reads the exercise id out of a by-id mock URL (`/org/exercises/{id}[/archive]`). */
function mockExerciseIdFromUrl(url: string | undefined): string {
  const match = /\/org\/exercises\/([^/]+)/.exec(url ?? '')
  return match?.[1] !== undefined ? decodeURIComponent(match[1]) : ''
}

function mockOk(data: unknown, config: InternalAxiosRequestConfig) {
  return Promise.resolve({ data, status: 200, statusText: 'OK', headers: {}, config })
}

function mockNotFound(config: InternalAxiosRequestConfig): Promise<never> {
  // The live 404 is bare: the same for another customer's exercise as for a missing one.
  return Promise.reject(mockError(HTTP_NOT_FOUND, 'Not Found', 'Not found.', config, ''))
}

/**
 * `PATCH /api/org/exercises/{id}`: the settings name rule (trim, strip markup,
 * 1..200) and the 404 for an id this organization does not own.
 */
const renameMockAdapter: AxiosAdapter = config => {
  const current = mockExercises.find(e => e.exerciseId === mockExerciseIdFromUrl(config.url))
  if (current === undefined) {
    return mockNotFound(config)
  }

  let parsed: unknown
  try {
    parsed = typeof config.data === 'string' ? JSON.parse(config.data) : config.data
  } catch {
    parsed = undefined
  }
  const body = (parsed ?? {}) as { name?: unknown }
  const name = typeof body.name === 'string' ? body.name.replace(/<[^>]*>/g, '').trim() : ''
  if (name.length === 0) {
    return Promise.reject(mockError(HTTP_BAD_REQUEST, 'Bad Request', 'name is required.', config))
  }
  if (name.length > MAX_NAME_LENGTH) {
    return Promise.reject(mockError(
      HTTP_BAD_REQUEST,
      'Bad Request',
      `name must be at most ${MAX_NAME_LENGTH} characters.`,
      config,
    ))
  }

  const renamed: OrgExerciseBody = { ...current, name }
  mockExercises = mockExercises.map(e => (e.exerciseId === current.exerciseId ? renamed : e))
  return mockOk(renamed, config)
}

/** `POST /api/org/exercises/{id}/archive`: completed only, else 409 `not-completed`. */
const archiveMockAdapter: AxiosAdapter = config => {
  const current = mockExercises.find(e => e.exerciseId === mockExerciseIdFromUrl(config.url))
  if (current === undefined) {
    return mockNotFound(config)
  }
  if (current.status !== 'completed' && current.status !== 'complete') {
    return Promise.reject(mockError(
      HTTP_CONFLICT,
      'Conflict',
      'The exercise is not completed.',
      config,
      { reason: NOT_COMPLETED_REASON },
    ))
  }

  const archived: OrgExerciseBody = { ...current, status: 'archived' }
  mockExercises = mockExercises.map(e => (e.exerciseId === current.exerciseId ? archived : e))
  return mockOk(archived, config)
}

/** `POST /api/org/exercises/{id}/unarchive`: the mock only archives completed ones, so back to that. */
const unarchiveMockAdapter: AxiosAdapter = config => {
  const current = mockExercises.find(e => e.exerciseId === mockExerciseIdFromUrl(config.url))
  if (current === undefined) {
    return mockNotFound(config)
  }
  if (current.status !== 'archived') {
    return Promise.reject(mockError(
      HTTP_CONFLICT,
      'Conflict',
      'The exercise is not archived.',
      config,
      { reason: NOT_ARCHIVED_REASON },
    ))
  }

  const restored: OrgExerciseBody = { ...current, status: 'completed' }
  mockExercises = mockExercises.map(e => (e.exerciseId === current.exerciseId ? restored : e))
  return mockOk(restored, config)
}

/** `POST /api/org/exercises/{id}/delete`: Build only, and only with the exact name. */
const deleteMockAdapter: AxiosAdapter = config => {
  const current = mockExercises.find(e => e.exerciseId === mockExerciseIdFromUrl(config.url))
  if (current === undefined) {
    return mockNotFound(config)
  }
  if (current.status !== 'build' || current.hasRun !== false) {
    return Promise.reject(mockError(
      HTTP_CONFLICT,
      'Conflict',
      'The exercise cannot be deleted.',
      config,
      { reason: NOT_DELETABLE_REASON },
    ))
  }

  let parsed: unknown
  try {
    parsed = typeof config.data === 'string' ? JSON.parse(config.data) : config.data
  } catch {
    parsed = undefined
  }
  const confirmName = ((parsed ?? {}) as { confirmName?: unknown }).confirmName
  if (typeof confirmName !== 'string' || confirmName.trim() !== current.name.trim()) {
    return Promise.reject(mockError(
      HTTP_BAD_REQUEST,
      'Bad Request',
      'Type the exercise\'s name exactly to delete it.',
      config,
    ))
  }

  mockExercises = mockExercises.filter(e => e.exerciseId !== current.exerciseId)
  return Promise.resolve({
    data: '',
    status: HTTP_NO_CONTENT,
    statusText: 'No Content',
    headers: {},
    config,
  })
}

/** `GET` and `POST /api/org/exercises/{id}/reset`: staged or completed only, with invented counts. */
const resetMockAdapter: AxiosAdapter = config => {
  const current = mockExercises.find(e => e.exerciseId === mockExerciseIdFromUrl(config.url))
  if (current === undefined) {
    return mockNotFound(config)
  }
  if (!['staged', 'completed', 'complete'].includes(current.status)) {
    return Promise.reject(mockError(
      HTTP_CONFLICT,
      'Conflict',
      'The exercise cannot be reset.',
      config,
      { reason: NOT_RESETTABLE_REASON },
    ))
  }

  const removed: ExerciseResetSummary = {
    posts: 412,
    messages: 9,
    stories: 3,
    files: 14,
    repliesToFix: 1,
    participantsKept: 50,
    evaluatorNotes: 6,
  }
  let exercise = current
  if (config.method === 'post') {
    const body = (typeof config.data === 'string' ? JSON.parse(config.data) : config.data) as { confirmName?: string }
    if (body.confirmName !== current.name.trim()) {
      return Promise.reject(mockError(
        HTTP_BAD_REQUEST,
        'Bad Request',
        'Type the exercise\'s name exactly to reset it.',
        config,
      ))
    }
    exercise = { ...current, status: 'build', hasRun: current.status !== 'staged' }
    mockExercises = mockExercises.map(e => (e.exerciseId === current.exerciseId ? exercise : e))
  }
  return Promise.resolve({ data: { exercise, removed }, status: 200, statusText: 'OK', headers: {}, config })
}

/** `POST /api/org/exercises/{id}/duplicate`: a new Build row, with invented counts. */
const duplicateMockAdapter: AxiosAdapter = config => {
  const current = mockExercises.find(e => e.exerciseId === mockExerciseIdFromUrl(config.url))
  if (current === undefined) {
    return mockNotFound(config)
  }

  const body = (typeof config.data === 'string' ? JSON.parse(config.data) : config.data) as { name: string }
  mockSequence += 1
  const hostname = allocateMockHostname(body.name)
  const copy: OrgExerciseBody = {
    ...current,
    exerciseId: `ex-mock-${mockSequence.toString().padStart(4, '0')}`,
    name: body.name,
    status: 'build',
    hasRun: false,
    hostname,
    siteUrl: `https://${hostname}.${MOCK_BASE_DOMAIN}`,
    createdAt: new Date().toISOString(),
  }
  mockExercises = [...mockExercises, copy]
  const copied: ExerciseCopySummary = {
    personas: 18,
    posts: 24,
    stories: 6,
    runSheetItems: 31,
    runSheetItemsLeftOut: 1,
    repliesToFix: 2,
    filesMissing: 0,
  }
  return Promise.resolve({
    data: { exercise: copy, copied },
    status: HTTP_CREATED,
    statusText: 'Created',
    headers: {},
    config,
  })
}

/** `GET /api/org/exercises` — the caller's organization's portfolio. */
const listMockAdapter: AxiosAdapter = config => Promise.resolve({
  data: [...mockExercises],
  status: 200,
  statusText: 'OK',
  headers: {},
  config,
})

/**
 * `POST /api/org/exercises` — reproduces the three outcomes the surface has to
 * handle: 400 (no name), 409 (hostname taken), 201 (created in `build`, with
 * the row actually appended so the subsequent list read reflects it).
 */
const createMockAdapter: AxiosAdapter = config => {
  let parsed: unknown
  try {
    parsed = typeof config.data === 'string' ? JSON.parse(config.data) : config.data
  } catch {
    parsed = undefined
  }

  const body = (parsed ?? {}) as { name?: unknown, hostname?: unknown }
  const name = typeof body.name === 'string' ? body.name.trim() : ''
  const proposed = typeof body.hostname === 'string' ? normalizeHostname(body.hostname) : ''

  if (name.length === 0) {
    return Promise.reject(
      mockError(HTTP_BAD_REQUEST, 'Bad Request', 'name is required.', config),
    )
  }

  if (proposed.length > 0 && mockExercises.some(e => e.hostname === proposed)) {
    return Promise.reject(
      mockError(
        HTTP_CONFLICT,
        'Conflict',
        'That hostname is already in use by another exercise.',
        config,
      ),
    )
  }

  mockSequence += 1
  const hostname = proposed.length > 0 ? proposed : allocateMockHostname(name)
  const created: OrgExerciseBody = {
    exerciseId: `ex-mock-${mockSequence.toString().padStart(4, '0')}`,
    // The live server STRIPS markup on ingest (NFR-004). The mock does the same
    // crude thing so a surface that renders the echoed name is exercised against
    // a server-shaped value, not the raw one it typed.
    name: name.replace(/<[^>]*>/g, '').trim(),
    // COR-032: a newly created exercise is ALWAYS `build`, never anything else.
    status: 'build',
    hasRun: false,
    hostname,
    siteUrl: `https://${hostname}.${MOCK_BASE_DOMAIN}`,
    createdAt: new Date().toISOString(),
  }
  mockExercises = [...mockExercises, created]

  const response: CreateExerciseResponseBody = {
    exercise: created,
    // The live server copies the CREATOR's own role. The mock session used in
    // dev/UAT is a planner, so that is what it echoes.
    assignedRole: 'planner',
  }

  return Promise.resolve({
    data: response,
    status: HTTP_CREATED,
    statusText: 'Created',
    headers: {},
    config,
  })
}

/**
 * The SINGLE mock/live flip point (WAVE0-REVIEW precedent 15): mock in dev/test,
 * real `/api/org/exercises` calls in a production build.
 */
const USE_MOCK_ORG_EXERCISES = USE_MOCK_DATA

// ---------------------------------------------------------------------------
// Wire validation
// ---------------------------------------------------------------------------

function isOrgExerciseBody(value: unknown): value is OrgExerciseBody {
  if (typeof value !== 'object' || value === null) return false
  const body = value as Record<string, unknown>
  return (
    typeof body.exerciseId === 'string' && body.exerciseId.length > 0
    && typeof body.name === 'string' && body.name.length > 0
    && typeof body.status === 'string' && body.status.length > 0
    && (body.hostname === undefined || body.hostname === null || typeof body.hostname === 'string')
    && (body.siteUrl === undefined || body.siteUrl === null || typeof body.siteUrl === 'string')
    && (body.createdAt === undefined || body.createdAt === null
      || typeof body.createdAt === 'string')
    && (body.canManage === undefined || typeof body.canManage === 'boolean')
    && (body.hasRun === undefined || typeof body.hasRun === 'boolean')
  )
}

function isOrgExerciseListBody(value: unknown): value is OrgExerciseBody[] {
  return Array.isArray(value) && value.every(isOrgExerciseBody)
}

/**
 * Projects a validated wire row onto the surface's own type. `null` hostname /
 * createdAt become `undefined` (genuinely unknown, per the DTO's own contract)
 * — never a fabricated stand-in.
 *
 * `status` is carried through VERBATIM. See `types.ts` for why this boundary
 * does not narrow it: an unrecognised literal must reach the row that renders
 * it, so that ONE odd row reads as "unrecognised" instead of blanking the whole
 * organization's portfolio behind a fail-closed throw.
 */
function toOrgExercise(body: OrgExerciseBody): OrgExercise {
  return {
    exerciseId: body.exerciseId,
    name: body.name,
    status: body.status,
    ...(typeof body.hostname === 'string' && body.hostname.length > 0
      ? { hostname: body.hostname }
      : {}),
    ...(typeof body.siteUrl === 'string' && isSiteUrl(body.siteUrl) ? { siteUrl: body.siteUrl } : {}),
    ...(typeof body.createdAt === 'string' && body.createdAt.length > 0
      ? { createdAt: body.createdAt }
      : {}),
    ...(typeof body.canManage === 'boolean' ? { canManage: body.canManage } : {}),
    ...(typeof body.hasRun === 'boolean' ? { hasRun: body.hasRun } : {}),
  }
}

/** Pulls a human-readable reason off a server error body (string or object). */
function extractServerMessage(data: unknown): string | undefined {
  if (typeof data === 'string') {
    const trimmed = data.trim()
    return trimmed.length > 0 ? trimmed : undefined
  }
  if (typeof data === 'object' && data !== null) {
    const body = data as Record<string, unknown>
    for (const key of ['message', 'detail', 'title', 'error'] as const) {
      const value = body[key]
      if (typeof value === 'string' && value.trim().length > 0) {
        return value.trim()
      }
    }
  }
  return undefined
}

/** Pulls the machine-readable `reason` off a 409 body (`{ reason: "not-completed" }`). */
function extractReason(data: unknown): string | undefined {
  if (typeof data === 'object' && data !== null) {
    const reason = (data as Record<string, unknown>).reason
    if (typeof reason === 'string' && reason.length > 0) return reason
  }
  return undefined
}

/** Translates any thrown transport failure into an `OrgExerciseError`. */
function toOrgExerciseError(error: unknown, fallbackMessage: string): OrgExerciseError {
  if (error instanceof OrgExerciseError) {
    return error
  }
  if (axios.isAxiosError(error)) {
    return new OrgExerciseError(error.message, {
      status: error.response?.status,
      serverMessage: extractServerMessage(error.response?.data),
      reason: extractReason(error.response?.data),
      cause: error,
    })
  }
  if (error instanceof Error) {
    return new OrgExerciseError(error.message, { cause: error })
  }
  return new OrgExerciseError(fallbackMessage, { cause: error })
}

// ---------------------------------------------------------------------------
// The two calls
// ---------------------------------------------------------------------------

/**
 * Lists the exercises the caller's ORGANIZATION owns (COR-075) — a strictly
 * different read from `GET /api/staff/assignments`, which is own-only and feeds
 * the exercise switcher. An org-admin administers runs they hold no assignment
 * on, so folding the two would either leak unassigned exercises into the
 * switcher or hide the organization's own runs from its administrator.
 *
 * Throws `OrgExerciseError` on a transport failure (401/403/network) or a
 * malformed body — fail closed, never a partial or defaulted list.
 */
export async function getOrgExercises(): Promise<OrgExercise[]> {
  let data: unknown
  try {
    const response = await api.get<OrgExerciseBody[]>(
      ORG_EXERCISES_ENDPOINT,
      USE_MOCK_ORG_EXERCISES ? { adapter: listMockAdapter } : undefined,
    )
    data = response.data
  } catch (error) {
    throw toOrgExerciseError(error, 'Could not load your organization’s exercises.')
  }

  if (!isOrgExerciseListBody(data)) {
    throw new OrgExerciseError('getOrgExercises: response was empty or malformed.')
  }

  return data.map(toOrgExercise)
}

/**
 * Creates one exercise under the caller's own organization (COR-074). The new
 * exercise is always in `build` status with an `Enrollment` minted for the
 * creator — both server-decided; this seam asserts neither.
 *
 * A blank `hostname` is OMITTED from the body rather than sent as `""`, so the
 * server takes its "allocate one for me" path instead of failing validation on
 * an empty proposal.
 *
 * Throws `OrgExerciseError`; use {@link isHostnameTakenError} to recognise the
 * recoverable 409 the form re-renders as a field error.
 */
export async function createOrgExercise(
  input: CreateExerciseInput,
): Promise<CreateExerciseResult> {
  const hostname = input.hostname?.trim() ?? ''
  const participantName = input.participantName?.trim() ?? ''
  const requestBody = {
    name: input.name.trim(),
    ...(hostname.length > 0 ? { hostname } : {}),
    ...(participantName.length > 0 ? { participantName } : {}),
  }

  let data: unknown
  try {
    const response = await api.post<CreateExerciseResponseBody>(
      ORG_EXERCISES_ENDPOINT,
      requestBody,
      USE_MOCK_ORG_EXERCISES ? { adapter: createMockAdapter } : undefined,
    )
    data = response.data
  } catch (error) {
    throw toOrgExerciseError(error, 'Could not create the exercise.')
  }

  if (typeof data !== 'object' || data === null) {
    throw new OrgExerciseError('createOrgExercise: response was empty or malformed.')
  }

  const body = data as Record<string, unknown>
  if (!isOrgExerciseBody(body.exercise) || typeof body.assignedRole !== 'string') {
    throw new OrgExerciseError('createOrgExercise: response was empty or malformed.')
  }

  return {
    exercise: toOrgExercise(body.exercise),
    assignedRole: body.assignedRole,
  }
}

/**
 * The domain a new exercise gets a name under (#679), or `null` when this environment gives
 * exercises no address of their own. Throws `OrgExerciseError` when it cannot be read.
 */
export async function getExerciseBaseDomain(): Promise<string | null> {
  let data: unknown
  try {
    const response = await api.get<unknown>(
      EXERCISE_ADDRESSES_ENDPOINT,
      USE_MOCK_ORG_EXERCISES ? { adapter: addressesMockAdapter } : undefined,
    )
    data = response.data
  } catch (error) {
    throw toOrgExerciseError(error, 'Could not read how exercises are addressed.')
  }

  const baseDomain = (data as { baseDomain?: unknown } | null)?.baseDomain
  return typeof baseDomain === 'string' && baseDomain.length > 0 ? baseDomain : null
}

/**
 * Renames one of the caller's organization's exercises (story 22). The server
 * applies the exercise-settings name rule; a refused name is a 400 whose reason
 * is on `serverMessage`. Throws `OrgExerciseError`.
 */
export async function renameOrgExercise(exerciseId: string, name: string): Promise<OrgExercise> {
  let data: unknown
  try {
    const response = await api.patch<OrgExerciseBody>(
      orgExerciseEndpoint(exerciseId),
      { name: name.trim() },
      USE_MOCK_ORG_EXERCISES ? { adapter: renameMockAdapter } : undefined,
    )
    data = response.data
  } catch (error) {
    throw toOrgExerciseError(error, 'Could not rename the exercise.')
  }

  if (!isOrgExerciseBody(data)) {
    throw new OrgExerciseError('renameOrgExercise: response was empty or malformed.')
  }
  return toOrgExercise(data)
}

/**
 * Archives one of the caller's organization's exercises (story 22). Only a
 * completed exercise archives; anything else is a 409 the caller recognises
 * with {@link isNotCompletedError}. Throws `OrgExerciseError`.
 */
export async function archiveOrgExercise(exerciseId: string): Promise<OrgExercise> {
  let data: unknown
  try {
    const response = await api.post<OrgExerciseBody>(
      `${orgExerciseEndpoint(exerciseId)}/archive`,
      undefined,
      USE_MOCK_ORG_EXERCISES ? { adapter: archiveMockAdapter } : undefined,
    )
    data = response.data
  } catch (error) {
    throw toOrgExerciseError(error, 'Could not archive the exercise.')
  }

  if (!isOrgExerciseBody(data)) {
    throw new OrgExerciseError('archiveOrgExercise: response was empty or malformed.')
  }
  return toOrgExercise(data)
}

/**
 * Restores one of the caller's organization's archived exercises to the state it was archived from
 * (#580). Org admin only. A 409 is told apart with {@link isNotArchivedError}. Throws
 * `OrgExerciseError`.
 */
export async function unarchiveOrgExercise(exerciseId: string): Promise<OrgExercise> {
  let data: unknown
  try {
    const response = await api.post<OrgExerciseBody>(
      `${orgExerciseEndpoint(exerciseId)}/unarchive`,
      undefined,
      USE_MOCK_ORG_EXERCISES ? { adapter: unarchiveMockAdapter } : undefined,
    )
    data = response.data
  } catch (error) {
    throw toOrgExerciseError(error, 'Could not restore the exercise.')
  }

  if (!isOrgExerciseBody(data)) {
    throw new OrgExerciseError('unarchiveOrgExercise: response was empty or malformed.')
  }
  return toOrgExercise(data)
}

/**
 * Deletes one of the caller's organization's exercises, with everything in it, for good (COR-032,
 * #581). Only an exercise still in Build that never ran can be deleted; the server checks
 * `confirmName` against the name it holds. The refusals are told apart with
 * {@link isNotDeletableError} and {@link isSignedInToItError}. Throws `OrgExerciseError`.
 */
export async function deleteOrgExercise(exerciseId: string, confirmName: string): Promise<void> {
  try {
    await api.post(
      `${orgExerciseEndpoint(exerciseId)}/delete`,
      { confirmName: confirmName.trim() },
      USE_MOCK_ORG_EXERCISES ? { adapter: deleteMockAdapter } : undefined,
    )
  } catch (error) {
    throw toOrgExerciseError(error, 'Could not delete the exercise.')
  }
}

const COPY_COUNTS = [
  'personas', 'posts', 'stories', 'runSheetItems', 'runSheetItemsLeftOut', 'repliesToFix', 'filesMissing',
] as const

function isExerciseCopySummary(value: unknown): value is ExerciseCopySummary {
  return typeof value === 'object' && value !== null
    && COPY_COUNTS.every(key => typeof (value as Record<string, unknown>)[key] === 'number')
}

/**
 * Makes a new exercise in Build from the prepared part of another (`POST /org/exercises/{id}/duplicate`, #76).
 *
 * @throws {OrgExerciseError} `404` for an exercise outside the caller's list, `400` for a refused name.
 */
export async function duplicateOrgExercise(
  exerciseId: string,
  name: string,
): Promise<DuplicateExerciseResult> {
  let data: unknown
  try {
    const response = await api.post<unknown>(
      `${orgExerciseEndpoint(exerciseId)}/duplicate`,
      { name: name.trim() },
      USE_MOCK_ORG_EXERCISES ? { adapter: duplicateMockAdapter } : undefined,
    )
    data = response.data
  } catch (error) {
    throw toOrgExerciseError(error, 'Could not duplicate the exercise.')
  }

  const body = (data ?? {}) as Record<string, unknown>
  if (!isOrgExerciseBody(body.exercise) || !isExerciseCopySummary(body.copied)) {
    throw new OrgExerciseError('duplicateOrgExercise: response was empty or malformed.')
  }
  return { exercise: toOrgExercise(body.exercise), copied: body.copied }
}

const RESET_COUNTS = [
  'posts', 'messages', 'stories', 'files', 'repliesToFix', 'participantsKept', 'evaluatorNotes',
] as const

function isExerciseResetSummary(value: unknown): value is ExerciseResetSummary {
  return typeof value === 'object' && value !== null
    && RESET_COUNTS.every(key => typeof (value as Record<string, unknown>)[key] === 'number')
}

function toResetExerciseResult(data: unknown): ResetExerciseResult {
  const body = (data ?? {}) as Record<string, unknown>
  if (!isOrgExerciseBody(body.exercise) || !isExerciseResetSummary(body.removed)) {
    throw new OrgExerciseError('reset: response was empty or malformed.')
  }
  return { exercise: toOrgExercise(body.exercise), removed: body.removed }
}

const resetMockConfig = () => (USE_MOCK_ORG_EXERCISES ? { adapter: resetMockAdapter } : undefined)

/** Counts what a reset would remove, and changes nothing. Throws `OrgExerciseError`. */
export async function previewOrgExerciseReset(exerciseId: string): Promise<ResetExerciseResult> {
  let data: unknown
  try {
    data = (await api.get<unknown>(`${orgExerciseEndpoint(exerciseId)}/reset`, resetMockConfig())).data
  } catch (error) {
    throw toOrgExerciseError(error, 'Could not count what a reset removes.')
  }
  return toResetExerciseResult(data)
}

/**
 * Takes a staged or completed exercise back to Build and removes its run, for good (#580). The server
 * checks `confirmName` against the name it holds.
 *
 * @throws {OrgExerciseError} `404` outside the caller's list, {@link isNotResettableError} in any
 * other state, `400` for another name.
 */
export async function resetOrgExercise(
  exerciseId: string,
  confirmName: string,
): Promise<ResetExerciseResult> {
  let data: unknown
  try {
    const response = await api.post<unknown>(
      `${orgExerciseEndpoint(exerciseId)}/reset`,
      { confirmName: confirmName.trim() },
      resetMockConfig(),
    )
    data = response.data
  } catch (error) {
    throw toOrgExerciseError(error, 'Could not reset the exercise.')
  }
  return toResetExerciseResult(data)
}
