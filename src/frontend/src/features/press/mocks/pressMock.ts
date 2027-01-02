/**
 * features/press/mocks/pressMock.ts
 * ---------------------------------------------------------------------------
 * The press mock seam (press-room story 01, #738; PC-5 `mocks/`). The same
 * mechanism as `withPortalMock`: every press request still goes through the
 * shared axios client (`api`), so base URL, headers and interceptors run
 * exactly as they will against the live PC-4 routes; only the transport is
 * swapped, at ONE env-guarded flip point (`USE_MOCK_PRESS`). A production
 * build without `VITE_USE_MOCK_DATA` sends real requests and fails closed.
 *
 * The adapter answers the author routes from the active scenario
 * (`activeNewsrooms` unless a test or harness picks another with
 * `setPressMockScenario`):
 *
 *   GET    /press/orgs, /press/releases, /press/releases/{id}
 *   POST   /press/releases            create a draft (version 0 -> 1)
 *   PUT    /press/releases/{id}       autosave; a stale `version` is a 409 whose
 *                                     body is the current release (story 07)
 *   DELETE /press/releases/{id}       an own draft only (else 409)
 *   POST   /press/documents           the PDF attachment (413 over 20 MB, 415 not
 *                                     a PDF, 422 for a file named "unsafe")
 *   POST   /press/releases/{id}/{verb}  publish, schedule, unschedule and the
 *                                     cross-post preview (story 08, `publishMock`)
 *   POST   /press/releases/{id}/revise  an `update` revision of a published release (story 11);
 *                                     the public mock reads follow it (`revisedPublic`)
 *   GET    /press/releases/{id}/revisions/{number}
 *                                     the wording that mock revision replaced (story 11)
 *
 * Writes land in an in-memory OVERLAY (drafts and edited fixtures), cleared by
 * `resetPressMockScenario` / `setPressMockScenario`, so the dev loop behaves
 * like the live pipeline with no backend. Anything else, and an unknown release
 * id, is a 404: the same single not-found the live API gives. It never reads or
 * sends an exercise id.
 *
 * World: participant (data only).
 */

import type { AxiosAdapter, AxiosRequestConfig, AxiosResponse, InternalAxiosRequestConfig } from 'axios'
import { USE_MOCK_DATA } from '@/core/config/mockData'
import { scenarioNow } from '@/core/clock'
import { getMockMediaAsset } from '@/core/media/mockMediaRegistry'
import { sanitizeBodyHtml } from '@/features/channels/primitives/body/sanitizeBody'
import type { ContentMediaDto } from '@/features/channels/contract'
import type {
  ReleaseAuthorDto,
  ReleaseContactDto,
  ReleaseDocumentDto,
  ReleaseOrgDto,
  ReleaseRevisionVersionDto,
} from '../contract/types'
import { PRESS_SCENARIOS, type PressScenarioKey } from './fixtures'
import { auditMock, resetApprovalMock, routeApprovalMock } from './approvalMock'
import { resetPublishMock, routePublishMock } from './publishMock'
import { resetRevisedPublic, setRevisedPublic } from './revisedPublic'

/**
 * The SINGLE mock/live flip point for every press request. Mock in dev/test
 * (or with the explicit `VITE_USE_MOCK_DATA=true` opt-in); live otherwise.
 */
export const USE_MOCK_PRESS = USE_MOCK_DATA

/** The mock's PDF cap, mirroring story 02's default (20 MiB). */
export const MOCK_DOCUMENT_MAX_BYTES = 20 * 1024 * 1024

const DEFAULT_SCENARIO: PressScenarioKey = 'activeNewsrooms'
let activeScenario: PressScenarioKey = DEFAULT_SCENARIO

/** Writes since the scenario was picked: created drafts and edited fixtures, by id. */
interface MockOverlay {
  readonly releases: Map<string, ReleaseAuthorDto>
  readonly deleted: Set<string>
  readonly documents: Map<string, ReleaseDocumentDto>
  /** What each mock revision replaced, by `{id}/{number}`. */
  readonly versions: Map<string, ReleaseRevisionVersionDto>
}

function freshOverlay(): MockOverlay {
  return { releases: new Map(), deleted: new Set(), documents: new Map(), versions: new Map() }
}

let overlay = freshOverlay()

/** Selects the scenario the adapter serves (tests, dev harnesses); clears the write overlay. */
export function setPressMockScenario(key: PressScenarioKey): void {
  activeScenario = key
  overlay = freshOverlay()
  resetPublishMock()
  resetApprovalMock()
  resetRevisedPublic()
}

/** Restores the default scenario (`activeNewsrooms`); call it in a test's cleanup. */
export function resetPressMockScenario(): void {
  activeScenario = DEFAULT_SCENARIO
  overlay = freshOverlay()
  resetPublishMock()
  resetApprovalMock()
  resetRevisedPublic()
}

/** The scenario the adapter serves now. */
export function getPressMockScenario(): PressScenarioKey {
  return activeScenario
}

function statusText(status: number): string {
  if (status >= 200 && status < 300) return 'OK'
  return status === 409 ? 'Conflict' : status === 404 ? 'Not Found' : 'Error'
}

function respond(
  config: InternalAxiosRequestConfig,
  status: number,
  data: unknown,
  headers: Record<string, string> = {},
): AxiosResponse {
  // A deep copy per response, so a consumer that mutates what it received can
  // never change the shared fixtures (or what the next test reads).
  const body: unknown = data === null ? null : structuredClone(data)
  return { data: body, status, statusText: statusText(status), headers, config }
}

type Candidate = Record<string, unknown>

function asRecord(value: unknown): Candidate | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Candidate) : null
}

function bodyOf(config: InternalAxiosRequestConfig): Candidate | null {
  const raw: unknown = config.data
  if (typeof raw === 'string') {
    try {
      return asRecord(JSON.parse(raw))
    } catch {
      return null
    }
  }
  return asRecord(raw)
}

function readOne(id: string): ReleaseAuthorDto | undefined {
  if (overlay.deleted.has(id)) return undefined
  return overlay.releases.get(id) ?? PRESS_SCENARIOS[activeScenario].releases.find(r => r.id === id)
}

function readAll(): ReleaseAuthorDto[] {
  const fixtures = PRESS_SCENARIOS[activeScenario].releases
    .filter(r => !overlay.deleted.has(r.id) && !overlay.releases.has(r.id))
  return [...overlay.releases.values(), ...fixtures]
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function contactOrNull(value: unknown): ReleaseContactDto | null {
  const c = asRecord(value)
  if (c === null || typeof c.name !== 'string' || c.name === '') return null
  return {
    name: c.name,
    title: stringOrNull(c.title),
    phone: stringOrNull(c.phone),
    email: stringOrNull(c.email),
  }
}

function documentMedia(document: ReleaseDocumentDto): ContentMediaDto {
  return {
    id: document.mediaId,
    kind: 'document',
    role: 'attachment',
    url: `/media/${document.mediaId}`,
    posterUrl: null,
    contentType: 'application/pdf',
    width: null,
    height: null,
    durationSec: null,
    alt: document.fileName,
    caption: null,
  }
}

function imageMedia(id: string, previous: readonly ContentMediaDto[]): ContentMediaDto | null {
  const known = previous.find(m => m.id === id)
  if (known) return known
  const asset = getMockMediaAsset(id)
  if (!asset || asset.kind !== 'image') return null
  return {
    id,
    kind: 'image',
    role: 'inline',
    url: asset.url.startsWith('/') ? asset.url : `/media/${id}`,
    posterUrl: null,
    contentType: 'image/jpeg',
    width: asset.width ?? null,
    height: asset.height ?? null,
    durationSec: null,
    alt: '',
    caption: null,
  }
}

/** Applies a write body onto `base` (a fresh draft or the current copy): the server's PUT. */
function applyWrite(
  base: ReleaseAuthorDto,
  body: Candidate,
  org: ReleaseOrgDto | undefined,
): ReleaseAuthorDto {
  const headline = typeof body.headline === 'string' ? body.headline : base.headline
  const bodyHtml = typeof body.bodyHtml === 'string' ? sanitizeBodyHtml(body.bodyHtml) : base.bodyHtml
  const contact = 'contact' in body ? contactOrNull(body.contact) : base.payload.contact
  const dateline = 'dateline' in body ? stringOrNull(body.dateline) : base.payload.dateline

  let document = base.payload.document
  if ('documentMediaId' in body) {
    const id = stringOrNull(body.documentMediaId)
    document = id === null ? null : (overlay.documents.get(id) ?? base.payload.document)
    if (document !== null && document.mediaId !== id) document = null
  }
  // Story 04's body: `images` carries `{ mediaId, alt }` (new or re-described), `imageMediaIds`
  // only already-attached ids. Absent both, the current images stay.
  const described = Array.isArray(body.images)
    ? body.images.flatMap((entry): { id: string, alt: string }[] => {
      const e = asRecord(entry)
      return e !== null && typeof e.mediaId === 'string' && typeof e.alt === 'string' && e.alt.trim() !== ''
        ? [{ id: e.mediaId, alt: e.alt.trim() }]
        : []
    })
    : null
  const attachedIds = Array.isArray(body.imageMediaIds)
    ? body.imageMediaIds.filter((x): x is string => typeof x === 'string')
    : null
  const images = described === null && attachedIds === null
    ? base.media.filter(m => m.kind === 'image')
    : [
      ...(attachedIds ?? [])
        .map(id => base.media.find(m => m.id === id && m.kind === 'image') ?? null),
      ...(described ?? []).map(({ id, alt }) => {
        const media = imageMedia(id, base.media)
        return media === null ? null : { ...media, alt }
      }),
    ].filter((m): m is ContentMediaDto => m !== null)

  const orgPersonaId = org?.personaId ?? base.orgPersonaId
  const hasBody = bodyHtml.trim() !== ''
  const inputPath = document !== null ? (hasBody ? 'both' : 'attachment') : 'rich'
  return {
    ...base,
    orgPersonaId,
    headline,
    bodyHtml,
    payload: { ...base.payload, orgPersonaId, inputPath, contact, dateline, document },
    media: [...(document ? [documentMedia(document)] : []), ...images],
    updatedScenarioTime: scenarioNow().toISOString(),
    savedScenarioTime: scenarioNow().toISOString(),
    lastEditedBy: { displayName: 'Dana Whitfield' },
    version: base.version + 1,
  }
}

function createDraft(body: Candidate): [number, unknown] {
  const org = PRESS_SCENARIOS[activeScenario].orgs.find(o => o.personaId === body.orgPersonaId)
  if (!org) return [404, null]
  const blank: ReleaseAuthorDto = {
    id: crypto.randomUUID(),
    orgPersonaId: org.personaId,
    state: 'draft',
    headline: '',
    bodyHtml: '',
    payload: {
      orgPersonaId: org.personaId,
      inputPath: 'rich',
      contact: org.letterhead.defaultContact,
      dateline: null,
      document: null,
      boilerplate: null,
      crossPost: null,
    },
    media: [],
    scheduledScenarioTime: null,
    updatedScenarioTime: null,
    // Like the server: a new draft's saved time is its creation (scenario time).
    savedScenarioTime: scenarioNow().toISOString(),
    lastEditedBy: null,
    returnNote: null,
    permalink: null,
    version: 0,
    revisions: [],
  }
  const created = applyWrite(blank, body, org)
  overlay.releases.set(created.id, created)
  return [201, created]
}

/** Story 04's 409: ProblemDetails with the current release under the `item` extension. */
function conflictBody(current: ReleaseAuthorDto): unknown {
  return {
    title: 'Conflict',
    status: 409,
    errors: {},
    item: current,
  }
}

function updateDraft(id: string, body: Candidate): [number, unknown] {
  const current = readOne(id)
  if (!current) return [404, null]
  const sent = body.version
  if (current.state !== 'draft' && current.state !== 'returned') return [409, conflictBody(current)]
  if (typeof sent !== 'number' || sent !== current.version) return [409, conflictBody(current)]
  // Like the server (story 04, OrgFixedMessage): a release's organization is fixed at creation.
  if (typeof body.orgPersonaId === 'string' && body.orgPersonaId !== current.orgPersonaId) return [400, null]
  const org = PRESS_SCENARIOS[activeScenario].orgs.find(o => o.personaId === current.orgPersonaId)
  // Seeds the gate's record from the copy an approver returned, for the next diff.
  if (current.state === 'returned') auditMock(current)
  const written = applyWrite(current, body, org)
  // Story 06: the first saved edit of a returned release makes it a draft again.
  const updated: ReleaseAuthorDto = current.state === 'returned'
    ? { ...written, state: 'draft', returnNote: null }
    : written
  overlay.releases.set(id, updated)
  return [200, updated]
}

/** Story 05's `revise`: a visible `update` of a published release, PUT-replace of its fields. */
function reviseRelease(id: string, body: Candidate): [number, unknown] {
  const current = readOne(id)
  if (!current) return [404, null]
  const fields = asRecord(body.fields)
  if (fields === null || (body.kind != null && body.kind !== 'update')) return [400, null]
  if (current.state !== 'published' || fields.version !== current.version) {
    return [409, conflictBody(current)]
  }
  if (typeof fields.headline !== 'string' || fields.headline.trim() === '') return [400, null]
  const note = stringOrNull(body.note)
  if (note !== null && note.length > 1000) return [400, null]
  const org = PRESS_SCENARIOS[activeScenario].orgs.find(o => o.personaId === current.orgPersonaId)
  const written = applyWrite(current, fields, org)
  const revision = {
    number: current.revisions.length + 1,
    kind: 'update' as const,
    scenarioTime: scenarioNow().toISOString(),
    note,
    revisedBy: { displayName: 'Dana Whitfield' },
  }
  overlay.versions.set(`${id}/${revision.number}`, {
    ...revision,
    headline: current.headline,
    bodyHtml: current.bodyHtml,
    contact: current.payload.contact,
    document: current.payload.document,
  })
  const revised: ReleaseAuthorDto = { ...written, revisions: [...current.revisions, revision] }
  overlay.releases.set(id, revised)
  setRevisedPublic(revised)
  return [200, { release: revised, pairedPost: null, approvalId: null, approversNotified: null }]
}

function uploadDocument(config: InternalAxiosRequestConfig): [number, unknown] {
  const form: unknown = config.data
  const file = form instanceof FormData ? form.get('file') : null
  if (!(file instanceof File)) return [400, null]
  if (file.size > MOCK_DOCUMENT_MAX_BYTES) return [413, null]
  if (file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name)) return [415, null]
  if (/unsafe/i.test(file.name)) return [422, null]
  const document: ReleaseDocumentDto = {
    mediaId: `mock-doc-${crypto.randomUUID()}`,
    fileName: file.name,
    sizeBytes: file.size,
  }
  overlay.documents.set(document.mediaId, document)
  config.onUploadProgress?.({
    loaded: file.size, total: file.size, progress: 1, bytes: file.size, lengthComputable: true,
  })
  return [201, document]
}

/** Resolves one request against the active scenario and the write overlay: `[status, body]`. */
function route(config: InternalAxiosRequestConfig): [number, unknown, Record<string, string>?] {
  const method = (config.method ?? 'get').toLowerCase()
  // A dummy origin only to parse the path; nothing is fetched.
  const url = new URL(config.url ?? '', 'http://mock.invalid')
  const segments = url.pathname.split('/').filter(Boolean)
  if (segments[0] !== 'press') return [404, null]
  const scenario = PRESS_SCENARIOS[activeScenario]

  if (segments[1] === 'documents' && segments.length === 2) {
    return method === 'post' ? uploadDocument(config) : [404, null]
  }
  if (segments[1] === 'orgs' && segments.length === 2) {
    return method === 'get' ? [200, scenario.orgs] : [404, null]
  }
  const store = {
    orgs: scenario.orgs,
    releases: readAll,
    read: readOne,
    write: (release: ReleaseAuthorDto) => { overlay.releases.set(release.id, release) },
  }
  if (segments[1] === 'approvals' && segments.length <= 4) {
    return routeApprovalMock(method, segments.slice(1), bodyOf(config), store)
  }
  if (segments[1] !== 'releases') return [404, null]

  if (segments.length === 2) {
    if (method === 'get') return [200, readAll()]
    if (method === 'post') {
      const body = bodyOf(config)
      return body ? createDraft(body) : [400, null]
    }
    return [404, null]
  }
  if (segments.length === 4 && segments[3] === 'audit') {
    const found = method === 'get' ? readOne(segments[2] ?? '') : undefined
    return found ? [200, auditMock(found)] : [404, null]
  }
  if (segments.length === 5 && segments[3] === 'revisions') {
    const version = overlay.versions.get(`${segments[2]}/${segments[4]}`)
    return method === 'get' && version ? [200, version] : [404, null]
  }
  if (segments.length === 4 && segments[3] === 'revise') {
    const body = bodyOf(config)
    return method === 'post' && body ? reviseRelease(segments[2] ?? '', body) : [404, null]
  }
  if (segments.length === 4) {
    return routePublishMock(method, segments[2] ?? '', segments[3] ?? '', bodyOf(config), store)
  }
  if (segments.length !== 3) return [404, null]
  const id = segments[2] ?? ''
  const release = readOne(id)
  if (!release) return [404, null]
  if (method === 'get') return [200, release]
  if (method === 'put') {
    const body = bodyOf(config)
    return body ? updateDraft(id, body) : [400, null]
  }
  if (method === 'delete') {
    if (release.state !== 'draft') return [409, null]
    overlay.releases.delete(id)
    overlay.deleted.add(id)
    return [204, null]
  }
  return [404, null]
}

/**
 * Answers press requests from the active scenario. A non-2xx rejects like
 * axios does for a real response (default `validateStatus`), so callers
 * exercise their not-found and conflict paths.
 */
export const pressMockAdapter: AxiosAdapter = config => {
  const [status, data, headers] = route(config)
  const response = respond(config, status, data, headers)
  if (status >= 200 && status < 300) return Promise.resolve(response)
  const error = Object.assign(new Error(`Request failed with status code ${status}`), {
    isAxiosError: true,
    config,
    response,
  })
  return Promise.reject(error)
}

/**
 * The request config every press call passes to `api`: the mock adapter
 * when `USE_MOCK_PRESS` is on, the caller's config untouched otherwise.
 */
export function withPressMock<D = unknown>(
  config?: AxiosRequestConfig<D>,
): AxiosRequestConfig<D> | undefined {
  return USE_MOCK_PRESS ? { ...config, adapter: pressMockAdapter } : config
}
