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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { api } from '@/core/services/api'
import { axiosError } from '@/features/channels/data/dataTestUtils'
import { pinScenarioClock, seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import {
  MOCK_EMBARGOED_RELEASE_AUTHOR,
  MOCK_KESTREL_ORG,
  MOCK_PENDING_RELEASE_AUTHOR,
  MOCK_PUBLISHED_RELEASE_AUTHOR,
  MOCK_RETURNED_RELEASE_AUTHOR,
  pressMockAdapter,
  setApprovalMockViewer,
  setPressMockScenario,
  MOCK_PUBLISHED_RELEASE_CONTENT,
  MOCK_RETRACTED_RELEASE_TOMBSTONE,
} from '../../mocks'
import { recordEmbargoCancel } from '../../mocks/approvalMock'
import { MOCK_HARBOR_RELEASE_CONTENT } from '../../mocks/publicFixtures'
import { fetchRelease } from '../../data'
import { attachedAltOf, fieldsFromRelease, toWriteRequest } from '../../composer/sheet/draftModel'
import { reviseRelease } from '../../composer/revise/reviseApi'
import {
  VERSION_UNAVAILABLE,
  VERSIONS_UNAVAILABLE,
} from '../../composer/revise/PreviousVersions'
import { installReadHarness, mountPress, summaryFrame } from '../readHarness'
import { breakReads, emptyList } from './brokenReads'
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

type Page = ReturnType<typeof mountPress>

interface Surface {
  readonly name: string
  readonly path: string
  /** Sets up the mock before the page mounts. */
  readonly arrange?: () => Promise<unknown> | void
  /** Resolves once the surface has fully rendered. */
  readonly ready: (page: Page) => Promise<unknown>
  /** EVERY time-like string on the page, all scenario time. */
  readonly timestamps: readonly string[]
  /** State chips on the page; omitted where there are none. */
  readonly chips?: () => readonly Element[]
  /** The page's one polite region (NFR-001). */
  readonly regions: readonly string[]
}

/** Dec 2, 2:25 PM CST: the dateline's text and its `datetime`. */
const KESTREL_PUBLISHED = ['2026-12-02T14:25:00-06:00', 'Dec 2, 2026', '2:25 PM']
const HARBOR_PUBLISHED = ['2026-12-02T11:40:00-06:00', 'Dec 2, 2026', '11:40 AM']

const PENDING = MOCK_PENDING_RELEASE_AUTHOR.id

/** A failed read is retried by the query before the page says so. */
const SLOW = { timeout: 8000 }
const only = (path: string) => (url: string) => url === path
const releaseRead = (url: string) => url.startsWith('/channels/press/content/')
/** Holds the matching reads; `held` then waits until one has been asked for. */
/** Never resolves until an entry arms it, so a loading entry that forgets to times out. */
let requested: Promise<void>
beforeEach(() => {
  requested = new Promise<never>(() => {})
})
const hang = (matches: (url: string) => boolean) => () => {
  requested = breakReads(matches, 'hang').hit
}
const held = async (marker: () => Promise<unknown>) => {
  await requested
  await marker()
}
const loading = () => held(() => screen.findByTestId('press-loading'))
const listOpening = () => held(() => screen.findByText('Opening the wire'))
const failed = () => screen.findByTestId('press-error', {}, SLOW)
const said = (words: string) => () => screen.findByText(words, { selector: 'p' }, SLOW)
const RETURNED = MOCK_RETURNED_RELEASE_AUTHOR.id
const desk = () => screen.findByTestId('approvals-desk')

async function submitInMock(id: string, liftAt?: string) {
  const config = { adapter: pressMockAdapter }
  const { data } = await api.get<{ version: number }>(`/press/releases/${id}`, config)
  await api.post(
    `/press/releases/${id}/${liftAt === undefined ? 'publish' : 'schedule'}`,
    { confirmed: true, version: data.version, ...(liftAt ? { scenarioTime: liftAt } : {}) },
    config,
  )
}

/** Dec 3, 6:00 AM CST, after the pinned scenario now; then the same, once it has passed. */
const LIFT = '2026-12-03T06:00:00-06:00'
const scheduleRequest = () => submitInMock(RETURNED, LIFT)
const lapsedRequest = async () => {
  await scheduleRequest()
  pinScenarioClock('2026-12-03T13:00:00Z')
}

const openApprove = async () => {
  await userEvent.click(await screen.findByRole('button', { name: 'Approve & release' }))
  return within(await screen.findByRole('dialog'))
}
const approve = async () => {
  await userEvent.click((await openApprove()).getByRole('button', { name: 'Approve & release' }))
  await screen.findByTestId('review-result')
}
const writeNote = async () => {
  await userEvent.type(
    await screen.findByRole('textbox', { name: /Note to the author/ }), 'Add the contact.',
  )
}
const openReturn = async () => {
  await writeNote()
  await userEvent.click(screen.getByRole('button', { name: 'Return for revision' }))
  return within(await screen.findByRole('dialog'))
}

/** Every later read of the pending review answers a changed release. */
const ejects: (() => void)[] = []
afterEach(() => ejects.splice(0).forEach(eject => eject()))
async function changeUnderReview({ client }: Page) {
  await screen.findByRole('button', { name: 'Approve & release' })
  const interceptor = api.interceptors.response.use(response => {
    if (response.config.url !== `/press/approvals/${PENDING}`) return response
    const data = response.data as { release: object }
    return {
      ...response,
      data: { ...data, release: { ...data.release, headline: 'Dock Road reopens', version: 2 } },
    }
  })
  ejects.push(() => api.interceptors.response.eject(interceptor))
  await act(() => client.invalidateQueries({ queryKey: ['press', 'ex-1'] }))
  await screen.findByTestId('changed-since-review')
}

/** Fails one kind of author read on the release page. */
function failReads(matches: (url: string) => boolean, status: number) {
  const real = api.get.bind(api)
  vi.spyOn(api, 'get').mockImplementation((url, config) => (
    matches(url) ? Promise.reject(axiosError(status)) : real(url, config)
  ))
}

async function failedVersions(page: Page, status: number, part: 'list' | 'version', words: string) {
  // The queries set their own `retry`; only the delay between tries is removed.
  page.client.setDefaultOptions({
    ...page.client.getDefaultOptions(), queries: { retry: false, retryDelay: 0 },
  })
  const toggle = await screen.findByRole('button', { name: 'Previous versions' })
  if (part === 'list') {
    failReads(url => url === `/press/releases/${MOCK_PUBLISHED_RELEASE_AUTHOR.id}`, status)
    await userEvent.click(toggle)
  } else {
    failReads(url => url.includes('/revisions/'), status)
    await userEvent.click(toggle)
    const entry = within(await screen.findByTestId('release-version'))
    await userEvent.click(entry.getByRole('button', { name: /^Before the update of/ }))
  }
  await screen.findByText(words, { selector: 'p' })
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
/**
 * The resubmitted release with a 6:00 AM lift: the return (3:05 / 3:12 PM), the request at
 * 6:00 PM and the requested lift time (`requestedTimingText`, `approveTimingText`,
 * `decisionText`).
 */
const EMBARGO = [
  'Dec 2, 2026', 'Dec 3, 2026', '3:05 PM', '3:12 PM', '6:00 PM', '6:00 AM',
]
/** The dateline, the 6:00 PM update marker and the "Before the update of" entry. */
const VERSIONED = [
  '2026-12-02T14:25:00-06:00', '2026-12-03T00:00:00.000Z', '2:25 PM', '6:00 PM',
  'Dec 2', 'Dec 2, 2026',
]

const scheduledRow = () => screen.findByTestId('scheduled-row')
const markers = () => screen.queryAllByTestId('revision-marker')

const READ_SURFACES: readonly Surface[] = [
  {
    name: 'review of an embargo request',
    path: `/press/approvals/${RETURNED}`,
    arrange: scheduleRequest,
    ready: async () => {
      await screen.findByText(/^Requested: embargo until Dec 3, 2026, 6:00 AM CST/)
    },
    timestamps: [...EMBARGO, 'waiting 0m'],
    regions: ['review-live'],
  },
  {
    name: 'embargo approve confirm',
    path: `/press/approvals/${RETURNED}`,
    arrange: scheduleRequest,
    ready: async () => {
      (await openApprove()).getByText(/^Embargoed until Dec 3, 2026, 6:00 AM CST/)
    },
    timestamps: [...EMBARGO, 'waiting 0m'],
    regions: ['review-live'],
  },
  {
    name: 'embargo approve confirm, the time has passed',
    path: `/press/approvals/${RETURNED}`,
    arrange: lapsedRequest,
    ready: async () => {
      (await openApprove()).getByText(/Dec 3, 2026, 6:00 AM CST, has passed\.$/)
    },
    timestamps: [...EMBARGO, 'waiting 13h 0m'],
    regions: ['review-live'],
  },
  {
    name: 'embargo approval decided',
    path: `/press/approvals/${RETURNED}`,
    arrange: scheduleRequest,
    ready: async () => {
      await approve()
      within(screen.getByTestId('review-result')).getByText(/^Approved\. Embargoed until Dec 3, 2026, 6:00 AM CST\./)
    },
    timestamps: EMBARGO,
    regions: ['review-live'],
    chips: () => [screen.getByTestId('review-result')],
  },
  {
    name: 'return note filled',
    path: `/press/approvals/${PENDING}`,
    ready: writeNote,
    timestamps: REVIEWED,
    regions: ['review-live'],
  },
  {
    name: 'return confirm dialog',
    path: `/press/approvals/${PENDING}`,
    ready: openReturn,
    timestamps: REVIEWED,
    regions: ['review-live'],
  },
  {
    name: 'returned to the author',
    path: `/press/approvals/${PENDING}`,
    ready: async () => {
      await userEvent.click((await openReturn()).getByRole('button', { name: 'Return to author' }))
      await screen.findByText('Returned to the author with your note.', { selector: 'p' })
    },
    timestamps: ['Dec 2, 2026', '3:40 PM', '6:00 PM'],
    regions: ['review-live'],
    chips: () => [screen.getByTestId('review-result')],
  },
  {
    name: 'changed while reviewing',
    path: `/press/approvals/${PENDING}`,
    ready: changeUnderReview,
    timestamps: REVIEWED,
    regions: ['review-live'],
  },
  {
    name: 'review of my own release',
    path: `/press/approvals/${PENDING}`,
    arrange: () => setApprovalMockViewer({ canApprove: false }),
    ready: () => screen.findByText(/another approver must approve it/),
    timestamps: REVIEWED,
    regions: ['review-live'],
  },
  {
    name: 'review with decisions closed (EndEx)',
    path: `/press/approvals/${PENDING}`,
    ready: async ({ endExercise }) => {
      await screen.findByRole('button', { name: 'Approve & release' })
      endExercise()
      await screen.findByText(/Decisions cannot be made right now/)
    },
    timestamps: REVIEWED,
    regions: ['review-live'],
  },
  {
    name: 'review with a decision problem',
    path: `/press/approvals/${PENDING}`,
    ready: async () => {
      vi.spyOn(api, 'post').mockRejectedValueOnce(axiosError(423))
      await userEvent.click((await openApprove()).getByRole('button', { name: 'Approve & release' }))
      const problem = await screen.findByTestId('review-problem')
      expect(problem.textContent)
        .toBe('Releasing is paused right now. Nothing was sent. Try again shortly.')
    },
    timestamps: REVIEWED,
    regions: ['review-live'],
    chips: () => [screen.getByTestId('review-problem')],
  },
  {
    name: 'review with nothing waiting',
    path: '/press/approvals/9a1c4e30-2b5d-4c6e-8f7a-0b1c2d3e4fff',
    ready: () => screen.findByText('That release is not waiting for your approval.'),
    timestamps: [],
    regions: ['review-live'],
  },
  {
    name: 'wire still opening',
    path: '/press',
    arrange: hang(only('/outlets')),
    ready: loading,
    timestamps: [],
    regions: ['press-page-announcer'],
  },
  {
    name: 'wire that did not load',
    path: '/press',
    arrange: () => breakReads(only('/outlets'), 500),
    ready: failed,
    timestamps: [],
    regions: ['press-page-announcer'],
  },
  {
    name: 'newsroom still opening',
    path: `/press/${MOCK_HARBOR_RELEASE_CONTENT.outlet.slug}`,
    arrange: hang(only('/outlets')),
    ready: loading,
    timestamps: [],
    regions: ['press-page-announcer'],
  },
  {
    name: 'newsroom that did not load',
    path: `/press/${MOCK_HARBOR_RELEASE_CONTENT.outlet.slug}`,
    arrange: () => breakReads(only('/outlets'), 500),
    ready: failed,
    timestamps: [],
    regions: ['press-page-announcer'],
  },
  {
    name: 'release still opening',
    path: MOCK_PUBLISHED_RELEASE_CONTENT.permalink,
    arrange: hang(only('/outlets')),
    ready: loading,
    timestamps: [],
    regions: ['press-page-announcer'],
  },
  {
    name: 'release that did not load',
    path: MOCK_PUBLISHED_RELEASE_CONTENT.permalink,
    arrange: () => breakReads(only('/outlets'), 500),
    ready: failed,
    timestamps: [],
    regions: ['press-page-announcer'],
  },
  {
    name: 'release whose own read hangs',
    path: MOCK_PUBLISHED_RELEASE_CONTENT.permalink,
    arrange: hang(releaseRead),
    ready: loading,
    timestamps: [],
    regions: ['press-page-announcer'],
  },
  {
    name: 'release whose own read failed',
    path: MOCK_PUBLISHED_RELEASE_CONTENT.permalink,
    arrange: () => breakReads(releaseRead, 500),
    ready: failed,
    timestamps: [],
    regions: ['press-page-announcer'],
  },
  {
    name: 'wire whose list did not load',
    path: '/press',
    arrange: () => breakReads(only('/channels/press/content'), 500),
    ready: failed,
    timestamps: [],
    regions: ['live-region-announcer'],
  },
  {
    name: 'newsroom whose list did not load',
    path: `/press/${MOCK_HARBOR_RELEASE_CONTENT.outlet.slug}`,
    arrange: () => breakReads(only('/channels/press/content'), 500),
    ready: failed,
    timestamps: [],
    regions: ['live-region-announcer'],
  },
  {
    name: 'embargoed preview still opening',
    path: MOCK_EMBARGOED_RELEASE_AUTHOR.permalink ?? '',
    arrange: hang(only('/press/releases')),
    ready: loading,
    timestamps: [],
    regions: ['press-page-announcer'],
  },
  {
    name: 'embargoed preview that did not load',
    path: MOCK_EMBARGOED_RELEASE_AUTHOR.permalink ?? '',
    arrange: () => breakReads(only('/press/releases'), 500),
    ready: failed,
    timestamps: [],
    regions: ['press-page-announcer'],
  },
  {
    name: 'approvals list that did not load',
    path: '/press/approvals',
    arrange: () => breakReads(only('/press/approvals'), 500),
    ready: said('The approval list did not open.'),
    timestamps: [],
    regions: ['press-page-announcer'],
  },
  {
    name: 'review that did not load',
    path: `/press/approvals/${PENDING}`,
    arrange: () => breakReads(only(`/press/approvals/${PENDING}`), 500),
    ready: said('The release did not open.'),
    timestamps: [],
    regions: ['review-live'],
  },
  {
    name: 'wire whose list is still opening',
    path: '/press',
    arrange: hang(only('/channels/press/content')),
    ready: listOpening,
    timestamps: [],
    regions: ['live-region-announcer'],
  },
  {
    name: 'empty wire',
    path: '/press',
    arrange: () => {
      setPressMockScenario('noOrgs')
      emptyList()
    },
    ready: () => screen.findByTestId('press-empty'),
    timestamps: [],
    regions: ['live-region-announcer'],
  },
  {
    name: 'newsroom whose list is still opening',
    path: `/press/${MOCK_HARBOR_RELEASE_CONTENT.outlet.slug}`,
    arrange: hang(only('/channels/press/content')),
    ready: listOpening,
    timestamps: [],
    regions: ['live-region-announcer'],
  },
  {
    name: 'empty newsroom',
    path: `/press/${MOCK_HARBOR_RELEASE_CONTENT.outlet.slug}`,
    arrange: () => {
      setPressMockScenario('noOrgs')
      emptyList()
    },
    ready: () => screen.findByTestId('press-empty'),
    timestamps: [],
    regions: ['live-region-announcer'],
  },
  {
    name: 'review still opening',
    path: `/press/approvals/${PENDING}`,
    arrange: hang(only(`/press/approvals/${PENDING}`)),
    ready: () => held(() => screen.findByText('Opening the release.')),
    timestamps: [],
    regions: ['review-live'],
  },
  {
    name: 'approvals list still opening',
    path: '/press/approvals',
    arrange: hang(only('/press/approvals')),
    ready: () => held(() => screen.findByText('Opening the approval list.')),
    timestamps: [],
    regions: ['press-page-announcer'],
  },
  {
    name: 'empty approvals list',
    path: '/press/approvals',
    arrange: () => setApprovalMockViewer({ approver: false }),
    ready: () => screen.findByText('Nothing is waiting for your approval.'),
    timestamps: [],
    regions: ['desk-announcer'],
  },
  {
    name: 'previous versions: the list is not available',
    path: MOCK_PUBLISHED_RELEASE_CONTENT.permalink,
    arrange: async () => reviseInMock(),
    ready: page => failedVersions(page, 404, 'list', VERSIONS_UNAVAILABLE),
    timestamps: VERSIONED.filter(time => time !== 'Dec 2'),
    regions: ['revise-announcer'],
  },
  {
    name: 'previous versions: the list did not load',
    path: MOCK_PUBLISHED_RELEASE_CONTENT.permalink,
    arrange: async () => reviseInMock(),
    ready: page => failedVersions(page, 500, 'list', 'Earlier versions did not load.'),
    timestamps: VERSIONED.filter(time => time !== 'Dec 2'),
    regions: ['revise-announcer'],
  },
  {
    name: 'previous versions: a version is not available',
    path: MOCK_PUBLISHED_RELEASE_CONTENT.permalink,
    arrange: async () => reviseInMock(),
    ready: page => failedVersions(page, 404, 'version', VERSION_UNAVAILABLE),
    timestamps: VERSIONED,
    regions: ['revise-announcer'],
  },
  {
    name: 'previous versions: a version did not load',
    path: MOCK_PUBLISHED_RELEASE_CONTENT.permalink,
    arrange: async () => reviseInMock(),
    ready: page => failedVersions(page, 500, 'version', 'That earlier version did not load.'),
    timestamps: VERSIONED,
    regions: ['revise-announcer'],
  },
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
      const wording = within(await screen.findByTestId('version-wording'))
      // The wording BEFORE the update: the original headline.
      expect(wording.getByRole('heading').textContent)
        .toBe(MOCK_PUBLISHED_RELEASE_CONTENT.headline)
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
      await screen.findAllByRole('link', { name: /^Update this release:/ })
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
  await ready(mountPress(path))
}

// 50 ms catches a region mounted on the next tick or by an effect, not one behind a slow timer.
const settle = () => act(async () => { await new Promise(done => setTimeout(done, 50)) })

describe.each(READ_SURFACES)('$name', { timeout: 20_000 }, surface => {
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

  it('has only its accepted polite regions', async () => {
    await show(surface)
    await waitFor(() => expect(politeRegions(document.body)).toEqual(surface.regions))
    // And still, a moment later: a second region may mount late.
    await settle()
    expect(politeRegions(document.body)).toEqual(surface.regions)
  })
})

describe.each(READ_SURFACES.filter(surface => surface.chips !== undefined))(
  '$name: state chips',
  { timeout: 20_000 },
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
