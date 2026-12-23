/**
 * Story 15 (#751): the public read pages (story 09) for accessibility (NFR-001) and scenario
 * time (COR-053): wire, newsroom, release page, tombstone and the author's embargoed preview.
 * Scenario now is 6:00 PM CST on Dec 2; the wall clock is faked years away.
 *
 * ADDING A SURFACE (story 10 approval inbox, 11 previous versions): one entry in
 * `READ_SURFACES`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import { pinScenarioClock, seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import {
  MOCK_EMBARGOED_RELEASE_AUTHOR,
  MOCK_PUBLISHED_RELEASE_CONTENT,
  MOCK_RETRACTED_RELEASE_TOMBSTONE,
} from '../../mocks'
import { MOCK_HARBOR_RELEASE_CONTENT } from '../../mocks/publicFixtures'
import { installReadHarness, mountPress, summaryFrame } from '../readHarness'
import { RUNNER_OFFSET_MINUTES } from './runnerZone'
import { iconAndText } from './a11y'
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
vi.mock('@/core/auth/session', async importOriginal => ({
  ...await importOriginal<typeof import('@/core/auth/session')>(),
  useOptionalSession: () => ({ accountId: 'acct-1', isReadOnly: false }),
}))

installReadHarness()

beforeEach(() => {
  pinScenarioClock('2026-12-03T00:00:00Z')
  vi.setSystemTime(Date.parse('2031-07-19T23:47:00Z'))
})

interface Surface {
  readonly name: string
  readonly path: string
  /** Resolves once the surface has fully rendered. */
  readonly ready: () => Promise<unknown>
  /** EVERY time-like string on the page, all scenario time. */
  readonly timestamps: readonly string[]
  /** State chips on the page; omitted where there are none. */
  readonly chips?: () => readonly Element[]
}

/** Dec 2, 2:25 PM CST: the dateline's text and its `datetime`. */
const KESTREL_PUBLISHED = ['2026-12-02T14:25:00-06:00', 'Dec 2, 2026', '2:25 PM']
const HARBOR_PUBLISHED = ['2026-12-02T11:40:00-06:00', 'Dec 2, 2026', '11:40 AM']

const scheduledRow = () => screen.findByTestId('scheduled-row')
const markers = () => screen.queryAllByTestId('revision-marker')

const READ_SURFACES: readonly Surface[] = [
  {
    name: 'wire (with the member\'s embargoed row)',
    path: '/press',
    ready: async () => {
      await scheduledRow()
      await screen.findAllByTestId('release-row')
    },
    timestamps: [
      ...KESTREL_PUBLISHED, ...HARBOR_PUBLISHED,
      // The embargoed row: the Dec 3 06:00 lift and its countdown.
      '6:00 AM', 'in 12h',
    ],
    chips: () => [screen.getByTestId('scheduled-chip')],
  },
  {
    name: 'newsroom',
    path: `/press/${MOCK_HARBOR_RELEASE_CONTENT.outlet.slug}`,
    ready: () => screen.findAllByTestId('release-row'),
    timestamps: HARBOR_PUBLISHED,
  },
  {
    name: 'release page',
    path: MOCK_PUBLISHED_RELEASE_CONTENT.permalink,
    ready: () => screen.findByTestId('release-paper'),
    timestamps: KESTREL_PUBLISHED,
  },
  {
    name: 'release page with an update marker',
    path: MOCK_HARBOR_RELEASE_CONTENT.permalink,
    ready: () => screen.findByTestId('revision-marker'),
    timestamps: [...HARBOR_PUBLISHED, '2026-12-02T13:05:00-06:00', '1:05 PM'],
    chips: () => markers(),
  },
  {
    name: 'tombstone',
    path: MOCK_RETRACTED_RELEASE_TOMBSTONE.permalink,
    ready: () => screen.findByTestId('release-tombstone'),
    timestamps: ['2026-12-02T17:30:00-06:00', 'Dec 2, 2026', '5:30 PM'],
    chips: () => [within(screen.getByTestId('release-tombstone')).getByRole('heading')],
  },
  {
    name: 'embargoed preview (author)',
    path: MOCK_EMBARGOED_RELEASE_AUTHOR.permalink ?? '',
    ready: () => screen.findByTestId('scheduled-banner'),
    // The Dec 3 06:00 lift: chip, hold line, dateline and countdown.
    timestamps: ['2026-12-03T06:00:00-06:00', 'DEC 3, 2026', 'Dec 3', '6:00 AM', 'in 12h'],
    chips: () => [screen.getByTestId('scheduled-chip')],
  },
]

describe.each(READ_SURFACES)('$name', ({ path, ready, timestamps }) => {
  async function arrange() {
    mountPress(path)
    await ready()
  }

  it('has no serious or critical axe violations', async () => {
    await arrange()
    expect(await seriousAxeViolations(document.body)).toEqual([])
  })

  it('shows scenario time only', async () => {
    await arrange()
    expect(timestampsIn(document.body)).toEqual([...new Set(timestamps)].sort())
  })
})

describe.each(READ_SURFACES.filter(surface => surface.chips !== undefined))(
  '$name: state chips',
  ({ path, ready, chips }) => {
    it('marks state with an icon and words, never colour alone', async () => {
      mountPress(path)
      await ready()
      const found = chips?.() ?? []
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
    await waitFor(() => expect(document.activeElement?.tagName).not.toBe('BUTTON'))
    const { id, permalink } = MOCK_PUBLISHED_RELEASE_CONTENT
    push('ContentRetracted', {
      id, permalink, channelId: 'press', retractedScenarioTime: '2026-12-02T17:58:00-06:00',
    })
    const notice = await screen.findByTestId('release-tombstone')
    const heading = within(notice).getByRole('heading', { name: /has been withdrawn/ })
    await waitFor(() => expect(document.activeElement).toBe(heading))
  })
})
