/**
 * features/press/mocks/revisedPublic.ts
 * ---------------------------------------------------------------------------
 * What a mocked `revise` (story 11) changes on the mocked PUBLIC reads: the author mock and the
 * public mock are separate stores, so the revised copy is noted here and applied to the public
 * item with the same id. Holds no fixtures, so it adds nothing to a live bundle but itself.
 *
 * World: participant (data only).
 */

import type { ChannelContentDto } from '@/features/channels/contract'
import type { ReleaseAuthorDto } from '../contract'

const revised = new Map<string, ReleaseAuthorDto>()

export function setRevisedPublic(release: ReleaseAuthorDto): void {
  revised.set(release.id, release)
}

export function resetRevisedPublic(): void {
  revised.clear()
}

/** The public item as the revision left it, or unchanged. */
export function withRevision(item: ChannelContentDto): ChannelContentDto {
  const release = revised.get(item.id)
  if (release === undefined) return item
  const { contact, dateline, document } = release.payload
  return {
    ...item,
    headline: release.headline,
    bodyHtml: release.bodyHtml,
    media: release.media,
    revisions: release.revisions,
    updatedScenarioTime: release.updatedScenarioTime,
    payload: {
      ...item.payload,
      contact: contact === null ? null : { ...contact },
      dateline,
      document: document === null ? null : { ...document },
    },
  }
}
