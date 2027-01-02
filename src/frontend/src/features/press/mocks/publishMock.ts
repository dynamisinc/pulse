/**
 * features/press/mocks/publishMock.ts
 * ---------------------------------------------------------------------------
 * The mock of story 05's publish verbs and cross-post preview (press-room story 08),
 * answered from `pressMock`'s scenario and write overlay. It mirrors
 * `ReleasePublishService`: 400 without `confirmed: true`, a version, or a future embargo
 * time; 409 (ProblemDetails with `item`) for an illegal transition or a stale version; 202
 * `pending_approval` for an org that requires approval (story 06's state).
 *
 * World: participant (data only).
 */

import { scenarioNow } from '@/core/clock'
import type { ReleaseAuthorDto, ReleaseOrgDto } from '../contract/types'
import { holdForApproval, recordEmbargoCancel, standingApprovalCovers } from './approvalMock'

export interface PublishMockStore {
  readonly orgs: readonly ReleaseOrgDto[]
  read(id: string): ReleaseAuthorDto | undefined
  write(release: ReleaseAuthorDto): void
}

/** As the server: the author's text, or the headline when they gave none. */
function askedPost(value: unknown, headline: string) {
  if (typeof value !== 'object' || value === null) return { crossPost: false, crossPostText: null }
  const text = 'text' in value && typeof value.text === 'string' ? value.text.trim() : ''
  return { crossPost: true, crossPostText: text || headline }
}

export type PublishMockVerb = 'publish' | 'schedule' | 'unschedule' | 'crosspost-preview'

/** `[status, body, response headers]`. */
export type PublishMockReply = [number, unknown, Record<string, string>?]

const CROSS_POST_MAX = 280
export const MOCK_CROSS_POST_TOO_LONG = 'The cross-post text must be at most 280 characters.'
export const MOCK_EMBARGO_PAST =
  'The embargo time cannot be earlier than the current scenario time.'

let limited: { verb: PublishMockVerb, times: number, retryAfterSeconds: number } | null = null

/** TEST / HARNESS: the next `times` calls of `verb` answer 429 with `Retry-After`. */
export function setPublishMockRateLimit(
  verb: PublishMockVerb,
  times = 1,
  retryAfterSeconds = 2,
): void {
  limited = { verb, times, retryAfterSeconds }
}

/** Clears the 429 knob (the press mock's scenario reset calls it). */
export function resetPublishMock(): void {
  limited = null
}

const refusal = (message: string): PublishMockReply =>
  [400, { status: 400, detail: message, errors: [message] }]

function crossPostTooLong(value: unknown): boolean {
  const text = (value as { text?: unknown } | null | undefined)?.text
  return typeof text === 'string' && Array.from(text.trim()).length > CROSS_POST_MAX
}

const slug = (text: string): string =>
  text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'release'

function permalinkOf(release: ReleaseAuthorDto, org: ReleaseOrgDto | undefined): string {
  return release.permalink ?? `/press/${slug(org?.name ?? 'org')}/${slug(release.headline)}`
}

const conflict = (item: ReleaseAuthorDto): [number, unknown] =>
  [409, { title: 'Conflict', status: 409, errors: [], item }]

export function routePublishMock(
  method: string,
  id: string,
  verb: string,
  body: Record<string, unknown> | null,
  store: PublishMockStore,
): PublishMockReply {
  const release = store.read(id)
  if (method !== 'post' || !release) return [404, null]
  if (limited !== null && limited.verb === verb && limited.times > 0) {
    limited.times -= 1
    return [429, { status: 429 }, { 'retry-after': String(limited.retryAfterSeconds) }]
  }
  const org = store.orgs.find(o => o.personaId === release.orgPersonaId)

  if (verb === 'crosspost-preview') {
    const image = release.media.find(m => m.kind === 'image') ?? null
    return [200, {
      title: release.headline || 'Untitled release',
      description: `News release from ${org?.name ?? 'the organization'}`,
      image,
      sourceName: org?.name ?? 'The Wire Room',
      handle: org?.pairedHandle ?? null,
      permalink: permalinkOf(release, org),
    }]
  }
  if (verb !== 'publish' && verb !== 'schedule' && verb !== 'unschedule') return [404, null]
  if (body === null || body.confirmed !== true || typeof body.version !== 'number') return [400, null]

  if (crossPostTooLong(body.crossPost)) return refusal(MOCK_CROSS_POST_TOO_LONG)
  const embargo = typeof body.scenarioTime === 'string' ? Date.parse(body.scenarioTime) : Number.NaN
  if (verb === 'schedule' && !(embargo >= scenarioNow().getTime())) return refusal(MOCK_EMBARGO_PAST)

  // Story 06: confirming again while pending is the same 202 on the same approval.
  if (release.state === 'pending_approval' && verb !== 'unschedule'
    && body.version === release.version) {
    const approvalId = holdForApproval(release, {
      action: 'publish', scheduledScenarioTime: null, crossPost: false, crossPostText: null,
    })
    return [202, { release, pairedPost: null, approvalId, approversNotified: null }]
  }

  const legal = verb === 'unschedule'
    ? release.state === 'scheduled'
    : release.state === 'draft' || release.state === 'returned'
      || (verb === 'publish' && release.state === 'scheduled')
  if (!legal || body.version !== release.version) return conflict(release)

  // Like the server: a schedule or a publish clears a refused schedule's notice (an
  // unschedule only follows a schedule, so it never meets one).
  const next: ReleaseAuthorDto = {
    ...release,
    version: release.version + 1,
    updatedScenarioTime: scenarioNow().toISOString(),
    scheduleRefused: null,
  }
  const answer = (
    status: number,
    saved: ReleaseAuthorDto,
    extra: { pairedPost?: string | null, approvalId?: string, approversNotified?: number },
  ): PublishMockReply => {
    store.write(saved)
    return [status, {
      release: saved,
      pairedPost: extra.pairedPost ? { status: extra.pairedPost, message: null } : null,
      approvalId: extra.approvalId ?? null,
      approversNotified: extra.approversNotified ?? null,
    }]
  }

  if (verb === 'unschedule') {
    recordEmbargoCancel(release)
    return answer(200, { ...next, state: 'draft', scheduledScenarioTime: null }, {
      approversNotified: org?.approvalRequired ? 1 : 0,
    })
  }
  const requested = {
    action: verb === 'schedule' ? 'schedule' as const : 'publish' as const,
    scheduledScenarioTime: verb === 'schedule' ? body.scenarioTime as string : null,
    ...askedPost(body.crossPost, release.headline),
  }
  if (org?.approvalRequired && !standingApprovalCovers(release, requested)) {
    // A hold is not a write: the server's gate returns before it bumps the version.
    const approvalId = holdForApproval(release, requested)
    // A request after the refusal is the author's next attempt: the notice goes (as on the server).
    return answer(202, { ...release, state: 'pending_approval', scheduleRefused: null }, { approvalId })
  }
  const asked = typeof body.crossPost === 'object' && body.crossPost !== null
  if (verb === 'schedule') {
    return answer(200, {
      ...next,
      state: 'scheduled',
      scheduledScenarioTime: body.scenarioTime as string,
      permalink: permalinkOf(release, org),
    }, { pairedPost: asked ? 'scheduled' : 'none' })
  }
  return answer(200, {
    ...next,
    state: 'published',
    scheduledScenarioTime: null,
    permalink: permalinkOf(release, org),
  }, { pairedPost: !asked ? 'none' : org?.pairedHandle ? 'posted' : 'skipped' })
}
