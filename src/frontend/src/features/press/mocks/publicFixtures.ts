/**
 * features/press/mocks/publicFixtures.ts
 * ---------------------------------------------------------------------------
 * Canned PUBLIC press reads (press-room story 09): the F06/F15 outlets and released content the
 * wire, newsrooms and release page show on the mock. Built on story 01's fixtures; typed against
 * FC-3. Fixed scenario-time strings (COR-053), host-relative URLs, no exercise id.
 *
 * World: participant (data only).
 */

import type { ChannelContentDto, OutletDto } from '@/features/channels/contract'
import { contentPermalink } from '@/features/channels/contract'
import {
  HARBOR_OUTLET,
  KESTREL_LOGO,
  KESTREL_OUTLET,
  MOCK_KESTREL_ORG,
  MOCK_PUBLISHED_RELEASE_CONTENT,
  MOCK_RETRACTED_RELEASE_TOMBSTONE,
} from './fixtures'

const WIRE_ROOM_ID = '4b7e2a10-6c3d-4f8e-9a1b-2c3d4e5f6a00'

function newsroom(
  ref: typeof KESTREL_OUTLET,
  extra: Partial<OutletDto> = {},
): OutletDto {
  return {
    id: ref.id,
    channelId: 'press',
    slug: ref.slug,
    name: ref.name,
    tagline: null,
    parentOutletId: WIRE_ROOM_ID,
    pairedPersonaId: null,
    logo: null,
    categories: [],
    skinKey: ref.skinKey,
    skinOverrides: null,
    homeRoute: `/press/${ref.slug}`,
    ...extra,
  }
}

export const MOCK_WIRE_ROOM_OUTLET: OutletDto = {
  id: WIRE_ROOM_ID,
  channelId: 'press',
  slug: 'wire-room',
  name: 'The Wire Room',
  tagline: null,
  parentOutletId: null,
  pairedPersonaId: null,
  logo: null,
  categories: [],
  skinKey: 'wire-room',
  skinOverrides: null,
  homeRoute: '/press/wire-room',
}

export const MOCK_PRESS_OUTLETS: readonly OutletDto[] = [
  MOCK_WIRE_ROOM_OUTLET,
  newsroom(KESTREL_OUTLET, {
    logo: KESTREL_LOGO,
    skinOverrides: {
      ext: { press: { letterheadAddress: MOCK_KESTREL_ORG.letterhead.address } },
    },
  }),
  newsroom(HARBOR_OUTLET),
]

const HARBOR_SLUG = 'dock-road-reopens'

export const MOCK_HARBOR_RELEASE_CONTENT: ChannelContentDto = {
  ...MOCK_PUBLISHED_RELEASE_CONTENT,
  id: '9a1c4e30-2b5d-4c6e-8f7a-0b1c2d3e4f06',
  outlet: HARBOR_OUTLET,
  slug: HARBOR_SLUG,
  permalink: contentPermalink('press', HARBOR_OUTLET.slug, HARBOR_SLUG),
  headline: 'Dock Road reopens to traffic',
  dek: 'Crews have cleared the scene and Dock Road is open in both directions.',
  publishedScenarioTime: '2026-12-02T11:40:00-06:00',
  updatedScenarioTime: '2026-12-02T13:05:00-06:00',
  bodyHtml: '<p>Crews have cleared the scene. Drivers should still expect utility vehicles.</p>',
  media: [],
  revisions: [
    {
      number: 1,
      kind: 'update',
      scenarioTime: '2026-12-02T13:05:00-06:00',
      note: 'Both directions are now open.',
    },
  ],
  payload: {
    org: { name: HARBOR_OUTLET.name, outletId: HARBOR_OUTLET.id },
    contact: { name: 'Marcus Reyes', title: null, phone: '404-555-0177', email: null },
    dateline: 'HARBOR POINT, Ga.',
    document: null,
  },
}

export const MOCK_PUBLIC_RELEASES: readonly ChannelContentDto[] = [
  MOCK_PUBLISHED_RELEASE_CONTENT,
  MOCK_HARBOR_RELEASE_CONTENT,
]

export const MOCK_PUBLIC_TOMBSTONES = [MOCK_RETRACTED_RELEASE_TOMBSTONE] as const
