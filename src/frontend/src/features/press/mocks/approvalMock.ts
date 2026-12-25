/**
 * features/press/mocks/approvalMock.ts
 * ---------------------------------------------------------------------------
 * The mock of story 06's approval gate (press-room story 10), answered from `pressMock`'s
 * scenario and write overlay. It mirrors `PressApprovalService`: an append-only trail per
 * release (the latest line decides), a hold that changes neither content nor version and keeps
 * the FIRST confirm's timing and cross-post, the inbox and review, approve (publishes or
 * embargoes as the author), return with a required note, and the author org's audit.
 *
 * The mock user is a routed approver of every request unless `setApprovalMockViewer` says
 * otherwise. The diff here is coarse (changed fields, the body as one removed and one added
 * run); the server's is by word.
 *
 * World: participant (data only).
 */

import { scenarioNow } from '@/core/clock'
import type { ReleaseAuthorDto, ReleaseOrgDto } from '../contract/types'

export interface ApprovalMockStore {
  readonly orgs: readonly ReleaseOrgDto[]
  readonly releases: () => readonly ReleaseAuthorDto[]
  read(id: string): ReleaseAuthorDto | undefined
  write(release: ReleaseAuthorDto): void
}

interface Timing {
  readonly action: 'publish' | 'schedule'
  readonly scheduledScenarioTime: string | null
  readonly crossPost: boolean
  readonly crossPostText: string | null
}

const PLAIN_NOW: Timing = {
  action: 'publish', scheduledScenarioTime: null, crossPost: false, crossPostText: null,
}

interface Entry {
  readonly id: string
  readonly kind: 'approval_requested' | 'approved' | 'returned' | 'embargo_cancelled' | 'closed'
  readonly by: { readonly displayName: string } | null
  readonly scenarioTime: string
  readonly note: string | null
  readonly timing: Timing | null
}

interface Record_ {
  readonly trail: Entry[]
  approvalId: string
  snapshot: ReleaseAuthorDto
  previous: { readonly release: ReleaseAuthorDto, readonly entry: Entry } | null
}

const APPROVER = 'Chief Alana Pierce'
const SEEDED_AT = '2026-12-02T09:53:00-06:00'

let records = new Map<string, Record_>()
let notices: { readonly releaseId: string, readonly entry: Entry }[] = []
let viewer = { approver: true, canApprove: true }
/** `refused`: approved, then the publish failed. `deferred`: recorded, publish not yet run. */
type PublishMode = 'ok' | 'refused' | 'deferred'
let publishMode: PublishMode = 'ok'
let deferredPublish: (() => void) | null = null

export function setApprovalMockPublish(mode: PublishMode): void {
  publishMode = mode
}

/** TEST / HARNESS: runs the publish a `deferred` approve left undone. */
export function completeApprovalMockPublish(): void {
  deferredPublish?.()
  deferredPublish = null
}

/** A refused publish leaves an approval that lets an identical republish through. */
export function standingApprovalCovers(release: ReleaseAuthorDto, asked: Timing): boolean {
  const record = records.get(release.id)
  if (record?.trail[record.trail.length - 1]?.kind !== 'approved') return false
  const request = [...record.trail].reverse().find(e => e.kind === 'approval_requested')
  return content(release) === content(record.snapshot)
    && JSON.stringify(request?.timing) === JSON.stringify(asked)
}

export function resetApprovalMock(): void {
  records = new Map()
  notices = []
  viewer = { approver: true, canApprove: true }
  publishMode = 'ok'
  deferredPublish = null
}

/** TEST / HARNESS: who the mock user is at the gate. */
export function setApprovalMockViewer(next: Partial<typeof viewer>): void {
  viewer = { ...viewer, ...next }
}

const entry = (
  kind: Entry['kind'],
  by: string | null,
  at: string,
  extra: Partial<Pick<Entry, 'note' | 'timing'>> = {},
): Entry => ({
  id: crypto.randomUUID(),
  kind,
  by: by === null ? null : { displayName: by },
  scenarioTime: at,
  note: extra.note ?? null,
  timing: extra.timing ?? null,
})

const now = () => scenarioNow().toISOString()

/** The record of a release, seeded from a fixture that is already pending or returned. */
function recordOf(release: ReleaseAuthorDto): Record_ | undefined {
  const known = records.get(release.id)
  if (known) return known
  if (release.state !== 'pending_approval' && release.state !== 'returned') return undefined
  const requested = entry(
    'approval_requested', release.lastEditedBy?.displayName ?? null,
    release.updatedScenarioTime ?? SEEDED_AT,
    { timing: PLAIN_NOW },
  )
  const trail = [requested]
  const note = release.returnNote
  if (note !== null) {
    trail.push(entry('returned', note.byDisplayName, note.scenarioTime, { note: note.text }))
  }
  const seeded: Record_ = {
    trail, approvalId: requested.id, snapshot: release, previous: null,
  }
  records.set(release.id, seeded)
  return seeded
}

/** A publish / schedule by an org with approval on: the approval id (the same while pending). */
export function holdForApproval(
  release: ReleaseAuthorDto,
  asked: Timing,
): string {
  const existing = recordOf(release)
  if (existing?.trail[existing.trail.length - 1]?.kind === 'approval_requested') {
    return existing.approvalId
  }
  const requested = entry('approval_requested', 'Dana Whitfield', now(), {
    timing: asked,
  })
  const last = existing?.trail[existing.trail.length - 1]
  records.set(release.id, {
    trail: [...(existing?.trail ?? []), requested],
    approvalId: requested.id,
    snapshot: structuredClone(release),
    previous: existing && last ? { release: existing.snapshot, entry: last } : null,
  })
  return requested.id
}

export function recordEmbargoCancel(release: ReleaseAuthorDto): void {
  const cancelled = entry('embargo_cancelled', 'Dana Whitfield', now())
  const existing = recordOf(release)
  if (existing) existing.trail.push(cancelled)
  else {
    records.set(release.id, {
      trail: [cancelled],
      approvalId: cancelled.id,
      snapshot: release,
      previous: null,
    })
  }
  notices = [{ releaseId: release.id, entry: cancelled }, ...notices]
}

const orgOf = (store: ApprovalMockStore, release: ReleaseAuthorDto) =>
  store.orgs.find(o => o.personaId === release.orgPersonaId)

function summary(store: ApprovalMockStore, release: ReleaseAuthorDto, record: Record_) {
  const request = [...record.trail].reverse().find(e => e.kind === 'approval_requested')
  if (!request) return null
  const after = record.trail[record.trail.indexOf(request) + 1]
  const status = after === undefined
    ? 'pending'
    : after.kind === 'embargo_cancelled' ? 'closed' : after.kind
  return {
    approvalId: record.approvalId,
    releaseId: release.id,
    orgPersonaId: release.orgPersonaId,
    orgName: orgOf(store, release)?.name ?? '',
    headline: release.headline,
    status,
    requestedBy: request.by,
    requestedScenarioTime: request.scenarioTime,
    timing: request.timing ?? PLAIN_NOW,
    crossPost: request.timing?.crossPost ?? false,
    crossPostText: request.timing?.crossPostText ?? null,
    version: release.version,
    canApprove: status === 'pending' && viewer.canApprove,
  }
}

const change = (before: string | null, after: string | null) =>
  before === after ? null : { before, after }

const plain = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()

const content = (r: ReleaseAuthorDto) => JSON.stringify([
  r.headline, r.bodyHtml, r.payload.dateline, r.payload.contact, r.payload.document, r.media,
])

/** The release is no longer what this request submitted. */
const contentChanged = (release: ReleaseAuthorDto, record: Record_) =>
  content(release) !== content(record.snapshot)

function diffOf(release: ReleaseAuthorDto, record: Record_) {
  const request = [...record.trail].reverse().find(e => e.kind === 'approval_requested')
  const previous = contentChanged(release, record) && request
    ? { release: record.snapshot, entry: { ...request, kind: 'pending' as const } }
    : record.previous
  if (previous === null) return null
  const before = previous.release
  const contact = (['name', 'title', 'phone', 'email'] as const).flatMap(field => {
    const was = before.payload.contact?.[field] ?? null
    const c = change(was, release.payload.contact?.[field] ?? null)
    return c === null ? [] : [{ field, ...c }]
  })
  const [oldBody, newBody] = [plain(before.bodyHtml), plain(release.bodyHtml)]
  const sameDocument = before.payload.document?.mediaId === release.payload.document?.mediaId
  return {
    baseline: {
      approvalId: record.approvalId,
      outcome: previous.entry.kind === 'embargo_cancelled' ? 'closed' : previous.entry.kind,
      scenarioTime: previous.entry.scenarioTime,
    },
    headline: change(before.headline, release.headline),
    dateline: change(before.payload.dateline, release.payload.dateline),
    contact,
    document: sameDocument
      ? null
      : { before: before.payload.document, after: release.payload.document },
    bodyChanged: oldBody !== newBody,
    body: oldBody === newBody
      ? [{ op: 'equal', text: newBody }]
      : [{ op: 'removed', text: oldBody }, { op: 'added', text: newBody }],
  }
}

function detail(store: ApprovalMockStore, release: ReleaseAuthorDto, record: Record_) {
  const approval = summary(store, release, record)
  if (approval === null) return null
  return {
    approval,
    release: {
      id: release.id,
      state: release.state,
      headline: release.headline,
      bodyHtml: release.bodyHtml,
      payload: {
        org: { name: approval.orgName, outletId: orgOf(store, release)?.outletId ?? null },
        contact: release.payload.contact,
        dateline: release.payload.dateline,
        document: release.payload.document,
      },
      media: release.media,
      version: release.version,
      letterhead: orgOf(store, release)?.letterhead ?? null,
    },
    diff: diffOf(release, record),
    contentChanged: contentChanged(release, record),
    audit: record.trail,
  }
}

const problem = (status: number, message: string): [number, unknown] =>
  [status, { status, detail: message, errors: [message] }]

/** A GUID, and not the empty one. */
const isRequestId = (value: string) =>
  /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value) && /[1-9a-f]/i.test(value)

function decide(
  store: ApprovalMockStore,
  release: ReleaseAuthorDto,
  record: Record_,
  verb: string,
  body: Record<string, unknown> | null,
): [number, unknown] {
  const approval = summary(store, release, record)
  if (approval === null || body === null) return [400, null]
  if (verb === 'approve' && body.confirmed !== true) return [400, null]
  if (verb === 'approve' && typeof body.version !== 'number') {
    return problem(400, 'Send the version of the release you reviewed.')
  }
  const note = typeof body.note === 'string' ? body.note.trim() : ''
  if (verb === 'return' && (note === '' || Array.from(note).length > 2000)) {
    return problem(400, 'A note is required: tell the author what to change.')
  }
  if (typeof body.approvalId !== 'string' || !isRequestId(body.approvalId)) {
    return problem(400, 'Send the approvalId of the request you reviewed.')
  }
  if (approval.status !== 'pending') {
    return problem(409, 'This release is no longer waiting for approval.')
  }
  if (body.approvalId !== record.approvalId) {
    return problem(409, 'This release was resubmitted since you opened it. Review it again.')
  }
  if (typeof body.version === 'number' && body.version !== release.version) {
    return problem(409, 'This release has changed since you opened it. Reload it and try again.')
  }
  const at = now()
  const decision = {
    approvalId: record.approvalId,
    releaseId: release.id,
    scenarioTime: at,
    scheduledScenarioTime: null as string | null,
    embargoLapsed: false,
    pairedPost: null as { status: string, message: null } | null,
  }
  if (verb === 'return') {
    record.trail.push(entry('returned', APPROVER, at, { note }))
    store.write({
      ...release,
      state: 'returned',
      returnNote: { text: note, byDisplayName: APPROVER, scenarioTime: at },
    })
    return [200, { ...decision, decision: 'returned', releaseState: 'returned' }]
  }
  if (!viewer.canApprove) {
    return problem(403, 'You submitted or wrote this release, so another approver must approve it.')
  }
  if (contentChanged(release, record)) {
    return problem(409, 'This release has changed since it was submitted for approval.')
  }
  record.trail.push(entry('approved', APPROVER, at))
  const when = approval.timing.scheduledScenarioTime
  const embargo = when !== null && Date.parse(when) > scenarioNow().getTime() ? when : null
  const org = orgOf(store, release)
  const state = embargo === null ? 'published' : 'scheduled'
  const publish = () => store.write({
    ...release,
    state,
    scheduledScenarioTime: embargo,
    updatedScenarioTime: at,
    permalink: release.permalink ?? `/press/mock/${release.id}`,
    version: release.version + 1,
  })
  if (publishMode === 'ok') publish()
  else {
    // The decision is committed before the publish: until then it reads as a draft.
    store.write({ ...release, state: 'draft' })
    if (publishMode === 'refused') {
      return problem(409, 'The release was approved, but it could not be published. The author '
        + 'can publish it without a new approval: The outlet is off.')
    }
    deferredPublish = publish
  }
  const post = !approval.crossPost ? 'none'
    : !org?.pairedHandle ? 'skipped' : embargo === null ? 'posted' : 'scheduled'
  return [200, {
    ...decision,
    decision: 'approved',
    releaseState: state,
    scheduledScenarioTime: embargo,
    embargoLapsed: when !== null && embargo === null,
    pairedPost: { status: post, message: null },
  }]
}

/** `/press/approvals...`: `segments` starts at `approvals`. */
export function routeApprovalMock(
  method: string,
  segments: readonly string[],
  body: Record<string, unknown> | null,
  store: ApprovalMockStore,
): [number, unknown] {
  const [, releaseId, verb] = segments
  if (releaseId === undefined) {
    if (method !== 'get') return [404, null]
    if (!viewer.approver) return [200, { pending: [], notices: [], isApprover: false }]
    const pending = store.releases()
      .filter(r => r.state === 'pending_approval')
      .flatMap(release => {
        const record = recordOf(release)
        const item = record && summary(store, release, record)
        return item ? [item] : []
      })
      .sort((a, b) => Date.parse(a.requestedScenarioTime) - Date.parse(b.requestedScenarioTime))
    const cancelled = notices.flatMap(({ releaseId: id, entry: e }) => {
      const release = store.read(id)
      const org = release && orgOf(store, release)
      return release && org?.approvalRequired
        ? [{
          id: e.id,
          kind: e.kind,
          releaseId: id,
          orgPersonaId: org.personaId,
          orgName: org.name,
          headline: release.headline,
          by: e.by,
          scenarioTime: e.scenarioTime,
        }]
        : []
    })
    return [200, { pending, notices: cancelled.slice(0, 20), isApprover: true }]
  }
  const release = store.read(releaseId)
  const record = release && recordOf(release)
  if (!viewer.approver || !release || !record) return [404, null]
  if (verb === undefined) {
    const found = method === 'get' ? detail(store, release, record) : null
    return found === null ? [404, null] : [200, found]
  }
  if (method !== 'post' || (verb !== 'approve' && verb !== 'return')) return [404, null]
  return decide(store, release, record, verb, body)
}

/** `GET /press/releases/{id}/audit`. */
export function auditMock(release: ReleaseAuthorDto): readonly Entry[] {
  return recordOf(release)?.trail ?? []
}
