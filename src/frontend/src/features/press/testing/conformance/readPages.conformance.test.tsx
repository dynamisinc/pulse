/**
 * Story 15 (#751): the public read pages (story 09) for accessibility (NFR-001) and scenario
 * time (COR-053): wire, newsroom, release page, tombstone and the author's embargoed preview.
 * Scenario now is 6:00 PM CST on Dec 2; the wall clock is faked years away.
 *
 * Stories 10 and 11 add the approval list and review, the wire's returned row, the desk strip
 * (on the newsroom and release page), "Previous versions" and the version wording.
 *
 * ADDING A SURFACE: one entry in `READ_SURFACES`; it gets the axe, timestamp, polite-region,
 * two-worlds (no MUI, FontAwesome only) and chip checks.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { api } from '@/core/services/api'
import { pinScenarioClock, seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import {
  MOCK_EMBARGOED_RELEASE_AUTHOR,
  MOCK_KESTREL_ORG,
  MOCK_PENDING_RELEASE_AUTHOR,
  MOCK_PUBLISHED_RELEASE_AUTHOR,
  MOCK_RETURNED_RELEASE_AUTHOR,
  pressMockAdapter,
  MOCK_PUBLISHED_RELEASE_CONTENT,
  MOCK_RETRACTED_RELEASE_TOMBSTONE,
} from '../../mocks'
import { recordEmbargoCancel } from '../../mocks/approvalMock'
import { MOCK_HARBOR_RELEASE_CONTENT } from '../../mocks/publicFixtures'
import { fetchRelease } from '../../data'
import { attachedAltOf, fieldsFromRelease, toWriteRequest } from '../../composer/sheet/draftModel'
import { reviseRelease } from '../../composer/revise/reviseApi'
import { installReadHarness, mountPress, summaryFrame } from '../readHarness'
import { RUNNER_OFFSET_MINUTES } from './runnerZone'
import { foreignUi, iconAndText, politeRegions } from './a11y'
import { timestampsIn } from './timestamps'

describe('the runner zone', () => {
  it('differs from the exercise zone (America/Chicago)', () => {
    expect(new Date(Date.parse('2026-12-02T16:05:00Z')).getTimezoneOffset())
      .toBe(RUNNER_OFFSET_MINUTES)
  })
})

vi.mock('@/core/exerciseContext', () => {
  const scope = { exerciseId: 'ex-1', timeZone: 'America/Chicago' }
  return { useExerciseContext: () => scope, useOptionalExerciseContext: () => scope }
})
vi.mock('@/core/auth', async importOriginal => ({
  ...await importOriginal<typeof import('@/core/auth')>(),
  useSession: () => ({ accountId: 'acct-1', isReadOnly: false, role: 'participant' }),
}))
vi.mock('@/core/auth/session', async importOriginal => ({
  ...await importOriginal<typeof import('@/core/auth/session')>(),
  useOptionalSession: () => ({ accountId: 'acct-1', isReadOnly: false }),
  useSession: () => ({ accountId: 'acct-1', isReadOnly: false, role: 'participant' }),
}))

installReadHarness()

beforeEach(() => {
  pinScenarioClock('2026-12-03T00:00:00Z')
  vi.setSystemTime(Date.parse('2031-07-19T23:47:00Z'))
})

interface Surface {
  readonly name: string
  readonly path: string
  /** Sets up the mock before the page mounts. */
  readonly arrange?: () => Promise<unknown> | void
  /** Resolves once the surface has fully rendered. */
  readonly ready: () => Promise<unknown>
  /** EVERY time-like string on the page, all scenario time. */
  readonly timestamps: readonly string[]
  /** State chips on the page; omitted where there are none. */
  readonly chips?: () => readonly Element[]
  /** The one polite region the page speaks through (NFR-001); none where it says nothing. */
  readonly regions: readonly string[]
}

/** Dec 2, 2:25 PM CST: the dateline's text and its `datetime`. */
const KESTREL_PUBLISHED = ['2026-12-02T14:25:00-06:00', 'Dec 2, 2026', '2:25 PM']
const HARBOR_PUBLISHED = ['2026-12-02T11:40:00-06:00', 'Dec 2, 2026', '11:40 AM']

const PENDING = MOCK_PENDING_RELEASE_AUTHOR.id
const RETURNED = MOCK_RETURNED_RELEASE_AUTHOR.id
const desk = () => screen.findByTestId('approvals-desk')

async function submitInMock(id: string) {
  const config = { adapter: pressMockAdapter }
  const { data } = await api.get<{ version: number }>(`/press/releases/${id}`, config)
  await api.post(
    `/press/releases/${id}/publish`, { confirmed: true, version: data.version }, config,
  )
}

/** An update, so the public page has a marker and an earlier version. */
async function reviseInMock() {
  const current = await fetchRelease(MOCK_PUBLISHED_RELEASE_AUTHOR.id)
  const fields = { ...fieldsFromRelease(current, MOCK_KESTREL_ORG), headline: 'Shelters updated' }
  await reviseRelease(current.id, {
    note: 'Corrected the shelter list',
    fields: toWriteRequest(fields, MOCK_KESTREL_ORG, current.version, attachedAltOf(current)),
  })
}

async function openVersions() {
  await userEvent.click(await screen.findByRole('button', { name: 'Previous versions' }))
  return within(await screen.findByTestId('release-version'))
}

/** The review of the fixture's 3:40 PM request, at 6:00 PM. */
const REVIEWED = ['Dec 2, 2026', '3:40 PM', 'waiting 2h 20m']
/** The dateline, the 6:00 PM update marker and the "Before the update of" entry. */
const VERSIONED = [
  '2026-12-02T14:25:00-06:00', '2026-12-03T00:00:00.000Z', '2:25 PM', '6:00 PM',
  'Dec 2', 'Dec 2, 2026',
]

const scheduledRow = () => screen.findByTestId('scheduled-row')
const markers = () => screen.queryAllByTestId('revision-marker')

const READ_SURFACES: readonly Surface[] = [
  {
    name: 'approvals list (with a cancelled embargo)',
    path: '/press/approvals',
    arrange: async () => recordEmbargoCancel(MOCK_RETURNED_RELEASE_AUTHOR),
    ready: async () => {
      await screen.findByTestId('approval-row')
      await screen.findByTestId('approval-notice')
    },
    // Waiting since 3:40 PM at 6:00 PM, and the notice's time.
    timestamps: ['Dec 2, 2026', '6:00 PM', 'waiting 2h 20m'],
    regions: ['desk-announcer'],
    chips: () => [screen.getByTestId('approval-row'), screen.getByTestId('approval-notice')],
  },
  {
    name: 'approval review',
    path: `/press/approvals/${PENDING}`,
    ready: () => screen.findByTestId('review-paper'),
    timestamps: REVIEWED,
    regions: ['review-live'],
  },
  {
    name: 'approval review of a resubmitted release (diff and wire record)',
    path: `/press/approvals/${RETURNED}`,
    arrange: async () => submitInMock(RETURNED),
    ready: () => screen.findByTestId('draft-diff'),
    timestamps: ['Dec 2, 2026', '3:05 PM', '3:12 PM', '6:00 PM', 'waiting 0m'],
    regions: ['review-live'],
  },
  {
    name: 'approval confirm dialog',
    path: `/press/approvals/${PENDING}`,
    ready: async () => {
      await userEvent.click(await screen.findByRole('button', { name: 'Approve & release' }))
      await screen.findByRole('dialog')
    },
    timestamps: REVIEWED,
    regions: ['review-live'],
  },
  {
    name: 'approval decided',
    path: `/press/approvals/${PENDING}`,
    ready: async () => {
      await userEvent.click(await screen.findByRole('button', { name: 'Approve & release' }))
      await userEvent.click(within(await screen.findByRole('dialog'))
        .getByRole('button', { name: 'Approve & release' }))
      await screen.findByTestId('review-result')
    },
    // Submitted 3:40 PM, approved now.
    timestamps: ['Dec 2, 2026', '3:40 PM', '6:00 PM'],
    regions: ['review-live'],
    chips: () => [screen.getByTestId('review-result')],
  },
  {
    name: 'previous versions on the release page',
    path: MOCK_PUBLISHED_RELEASE_CONTENT.permalink,
    arrange: async () => reviseInMock(),
    ready: openVersions,
    timestamps: VERSIONED,
    regions: ['revise-announcer'],
    chips: () => [screen.getByTestId('revision-marker')],
  },
  {
    name: 'version wording',
    path: MOCK_PUBLISHED_RELEASE_CONTENT.permalink,
    arrange: async () => reviseInMock(),
    ready: async () => {
      const entry = await openVersions()
      await userEvent.click(entry.getByRole('button', { name: /^Before the update of/ }))
      await screen.findByTestId('version-wording')
    },
    timestamps: VERSIONED,
    regions: ['revise-announcer'],
  },
  {
    name: 'wire (with the member\'s embargoed row)',
    path: '/press',
    ready: async () => {
      await scheduledRow()
      await screen.findByTestId('returned-row')
      await screen.findByRole('link', { name: /^Approvals \(/ })
      await screen.findAllByTestId('release-row')
    },
    timestamps: [
      ...KESTREL_PUBLISHED, ...HARBOR_PUBLISHED,
      // The embargoed row: the Dec 3 06:00 lift and its countdown.
      '6:00 AM', 'in 12h',
    ],
    regions: ['live-region-announcer'],
    chips: () => [
      screen.getByTestId('scheduled-chip'),
      within(screen.getByTestId('returned-row')).getByText('Returned for revision'),
    ],
  },
  {
    name: 'newsroom (with the desk strip)',
    path: `/press/${MOCK_HARBOR_RELEASE_CONTENT.outlet.slug}`,
    ready: async () => {
      await desk()
      await screen.findAllByTestId('release-row')
    },
    timestamps: HARBOR_PUBLISHED,
    regions: ['live-region-announcer'],
    chips: () => [screen.getByRole('link', { name: /^Returned for revision:/ })],
  },
  {
    name: 'release page (with the desk strip)',
    path: MOCK_PUBLISHED_RELEASE_CONTENT.permalink,
    ready: async () => {
      await desk()
      await screen.findByTestId('release-paper')
      await screen.findByRole('link', { name: /^Update this release/ })
    },
    timestamps: KESTREL_PUBLISHED,
    regions: ['revise-announcer'],
  },
  {
    name: 'release page with an update marker',
    path: MOCK_HARBOR_RELEASE_CONTENT.permalink,
    ready: () => screen.findByTestId('revision-marker'),
    timestamps: [...HARBOR_PUBLISHED, '2026-12-02T13:05:00-06:00', '1:05 PM'],
    regions: ['revise-announcer'],
    chips: () => markers(),
  },
  {
    name: 'tombstone',
    path: MOCK_RETRACTED_RELEASE_TOMBSTONE.permalink,
    ready: () => screen.findByTestId('release-tombstone'),
    timestamps: ['2026-12-02T17:30:00-06:00', 'Dec 2, 2026', '5:30 PM'],
    regions: ['desk-announcer'],
    chips: () => [within(screen.getByTestId('release-tombstone')).getByRole('heading')],
  },
  {
    name: 'embargoed preview (author)',
    path: MOCK_EMBARGOED_RELEASE_AUTHOR.permalink ?? '',
    ready: () => screen.findByTestId('scheduled-banner'),
    // The Dec 3 06:00 lift: chip, hold line, dateline and countdown.
    timestamps: ['2026-12-03T06:00:00-06:00', 'DEC 3, 2026', 'Dec 3', '6:00 AM', 'in 12h'],
    regions: ['desk-announcer'],
    chips: () => [screen.getByTestId('scheduled-chip')],
  },
]

async function show({ path, arrange, ready }: Surface) {
  await arrange?.()
  mountPress(path)
  await ready()
}

describe.each(READ_SURFACES)('$name', surface => {
  it('has no serious or critical axe violations', async () => {
    await show(surface)
    expect(await seriousAxeViolations(document.body)).toEqual([])
  })

  it('shows scenario time only', async () => {
    await show(surface)
    expect(timestampsIn(document.body)).toEqual([...new Set(surface.timestamps)].sort())
  })

  it('is participant UI: no MUI, FontAwesome icons only', async () => {
    await show(surface)
    expect(foreignUi(document.body)).toEqual([])
  })

  it('has one polite region', async () => {
    await show(surface)
    await waitFor(() => expect(politeRegions(document.body)).toEqual(surface.regions))
  })
})

describe.each(READ_SURFACES.filter(surface => surface.chips !== undefined))(
  '$name: state chips',
  surface => {
    it('marks state with an icon and words, never colour alone', async () => {
      await show(surface)
      const found = surface.chips?.() ?? []
      expect(found.length).toBeGreaterThan(0)
      for (const chip of found) expect(iconAndText(chip)).toEqual({ icon: true, text: true })
    })
  },
)

describe('live regions (NFR-001)', () => {
  it('the wire announces an arrival politely', async () => {
    const { push } = mountPress('/press')
    await screen.findAllByTestId('release-row')
    const region = screen.getByTestId('live-region-announcer')
    expect(region.getAttribute('aria-live')).toBe('polite')
    expect(region.textContent?.trim()).toBe('')
    push('ContentPublished', summaryFrame(MOCK_PUBLISHED_RELEASE_CONTENT, {
      id: 'new-1',
      slug: 'curfew-lifts',
      permalink: '/press/kestrel-county-em/curfew-lifts',
      headline: 'Curfew lifts at dawn',
      publishedScenarioTime: '2026-12-02T17:55:00-06:00',
    }))
    await waitFor(() => expect(region.textContent).toContain('1 new release'))
  })

  it('a release withdrawn under the reader moves focus to the notice', async () => {
    const { push } = mountPress(MOCK_PUBLISHED_RELEASE_CONTENT.permalink)
    await screen.findByTestId('release-paper')
    const { id, permalink } = MOCK_PUBLISHED_RELEASE_CONTENT
    push('ContentRetracted', {
      id, permalink, channelId: 'press', retractedScenarioTime: '2026-12-02T17:58:00-06:00',
    })
    const notice = await screen.findByTestId('release-tombstone')
    const heading = within(notice).getByRole('heading', { name: /has been withdrawn/ })
    await waitFor(() => expect(document.activeElement).toBe(heading))
  })
})
