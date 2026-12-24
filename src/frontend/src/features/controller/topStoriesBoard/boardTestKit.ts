/**
 * TEST-ONLY helpers for the Top Stories board suites: published News items seeded into the
 * in-memory staff server (`contentMock`) with chosen ranks and publish order.
 */
import { contentMock } from '../content/contentMock'

/** Creates and publishes one article; returns its id. */
export async function publishStory(
  headline: string,
  { rank = null, background = false }: { rank?: number | null; background?: boolean } = {},
): Promise<string> {
  const outlet = (await contentMock.outlets()).find(candidate => candidate.channelId === 'news')
  if (!outlet) throw new Error('no news outlet')
  const created = await contentMock.create({
    kind: 'article',
    outletId: outlet.id,
    headline,
    dek: null,
    kicker: null,
    category: null,
    bylineName: null,
    bylinePersonaId: null,
    bodyHtml: '<p>Body</p>',
    heroMediaId: null,
    media: [],
    payload: {},
    background,
    featuredRank: rank,
    scheduledScenarioTime: null,
    externalSource: null,
    externalRef: null,
    version: 0,
  })
  await contentMock.publish(created.id, null)
  return created.id
}

/** Retracts every seeded published News item, so a suite starts from an empty portal. */
export async function clearPublishedNews(): Promise<void> {
  const rows = await contentMock.list({ channel: 'news', status: 'published', outletId: '', kind: '' })
  for (const row of rows) await contentMock.remove(row.id)
}
