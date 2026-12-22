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

export interface PublishMockStore {
  readonly orgs: readonly ReleaseOrgDto[]
  read(id: string): ReleaseAuthorDto | undefined
  write(release: ReleaseAuthorDto): void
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
): [number, unknown] {
  const release = store.read(id)
  if (method !== 'post' || !release) return [404, null]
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

  const embargo = typeof body.scenarioTime === 'string' ? Date.parse(body.scenarioTime) : Number.NaN
  if (verb === 'schedule' && !(embargo >= scenarioNow().getTime())) return [400, null]

  const legal = verb === 'unschedule'
    ? release.state === 'scheduled'
    : release.state === 'draft' || release.state === 'returned'
      || (verb === 'publish' && release.state === 'scheduled')
  if (!legal || body.version !== release.version) return conflict(release)

  const next: ReleaseAuthorDto = {
    ...release,
    version: release.version + 1,
    updatedScenarioTime: scenarioNow().toISOString(),
  }
  const answer = (
    status: number,
    saved: ReleaseAuthorDto,
    extra: { pairedPost?: string | null, approvalId?: string, approversNotified?: number },
  ): [number, unknown] => {
    store.write(saved)
    return [status, {
      release: saved,
      pairedPost: extra.pairedPost ? { status: extra.pairedPost, message: null } : null,
      approvalId: extra.approvalId ?? null,
      approversNotified: extra.approversNotified ?? null,
    }]
  }

  if (verb === 'unschedule') {
    return answer(200, { ...next, state: 'draft', scheduledScenarioTime: null }, {
      approversNotified: org?.approvalRequired ? 1 : 0,
    })
  }
  if (org?.approvalRequired) {
    return answer(202, { ...next, state: 'pending_approval' }, { approvalId: crypto.randomUUID() })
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
