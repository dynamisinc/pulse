/**
 * Story 15 (#751): the composer sweep (stories 07 / 08) for accessibility (NFR-001) and
 * scenario time (COR-053). Real composer, panel, confirm sheet, autosave and press mock.
 * The scenario clock is pinned (10:05 AM CST) and the WALL clock is faked somewhere else
 * entirely, so a wall-clock stamp cannot pass for a scenario one.
 *
 * Stories 10 and 11 are swept through the real channel route (`mountPress`), which mounts the
 * desk strip, the returned banner, the wire record and the revise panel as the app does.
 *
 * ADDING A COMPOSER STATE: one entry in `COMPOSER_SURFACES`; it gets the axe, timestamp,
 * polite-region, two-worlds (no MUI, FontAwesome only) and chip checks.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { api } from '@/core/services/api'
import { axiosError } from '@/features/channels/data/dataTestUtils'
import { seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import {
  MOCK_KESTREL_ORG,
  MOCK_PENDING_RELEASE_AUTHOR,
  MOCK_PUBLISHED_RELEASE_AUTHOR,
  MOCK_RETURNED_RELEASE_AUTHOR,
  pressMockAdapter,
  setApprovalMockPublish,
  setPressMockScenario,
} from '../../mocks'
import { fetchRelease } from '../../data'
import { attachedAltOf, fieldsFromRelease, toWriteRequest } from '../../composer/sheet/draftModel'
import { reviseRelease } from '../../composer/revise/reviseApi'
import { revisePath } from '../../composer/revise/revisePath'
import { PublishPanel } from '../../composer/publish/PublishPanel'
import { ReleaseComposer, type ReleaseComposerProps } from '../../composer/sheet/ReleaseComposer'
import { renderWithProviders } from '../../composer/sheet/testing/composerTestUtils'
import { installReadHarness, mountPress } from '../readHarness'
import { breakReads } from './brokenReads'
import { RUNNER_OFFSET_MINUTES } from './runnerZone'
import { foreignUi, iconAndText, politeRegions, tabTo } from './a11y'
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

/** Far from the pinned scenario instant in every field. */
const WALL = '2031-07-19T23:47:00Z'
beforeEach(() => {
  vi.setSystemTime(Date.parse(WALL))
})

function mount(props: Partial<ReleaseComposerProps> = {}) {
  renderWithProviders(
    <ReleaseComposer
      orgs={[MOCK_KESTREL_ORG]}
      initialRelease={null}
      debounceMs={15}
      publishPanel={context => <PublishPanel context={context} previewDebounceMs={20} />}
      {...props}
    />,
  )
}

const panel = () => within(screen.getByTestId('publish-panel'))
const headline = () => screen.getByRole('textbox', { name: 'Headline' })
const saved = () => waitFor(() =>
  expect(screen.getByTestId('autosave-status').textContent).toBe('Saved at 10:05 AM'))

async function writeHeadline() {
  await userEvent.type(headline(), 'Shelters open tonight')
  await saved()
}

async function attachPdf() {
  await userEvent.upload(
    screen.getByTestId('pdf-input'),
    new File(['%PDF-1.7'], 'plan.pdf', { type: 'application/pdf' }),
  )
  await screen.findByTestId('attachment-chip')
}

async function chooseEmbargo() {
  await writeHeadline()
  await userEvent.click(panel().getByRole('radio', { name: /Embargo until/ }))
}

async function confirm(open: string, send: string) {
  await userEvent.click(panel().getByRole('button', { name: open }))
  const dialog = await screen.findByRole('dialog')
  await userEvent.click(within(dialog).getByRole('button', { name: send }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
}

const composeOf = (id: string) => `/press/compose/${id}`
const only = (path: string) => (url: string) => url === path

/** Resolves once the read a loading entry holds has been asked for. */
let requested: Promise<void>
// Never resolves until an entry arms it, so a loading entry that forgets to times out.
beforeEach(() => {
  requested = new Promise<never>(() => {})
})

/** Mounts a composer STATE page. A failed read is retried before the page says so. */
async function showState(path: string, state: 'loading' | 'error' | 'readOnly' | 'notFound') {
  mountPress(path)
  // A held read must have been asked for before the loading line counts.
  if (state === 'loading') await requested
  await screen.findByTestId(`composer-state-${state}`, {}, { timeout: 8000 })
}
const deskBadge = () => screen.findByRole('link', { name: /^Approvals \(\d+\)$/ })

/** Another approver's approve, posted straight to the mock. */
async function approveInMock(id: string) {
  const config = { adapter: pressMockAdapter }
  const { data } = await api.get<{ approval: { approvalId: string, version: number } }>(
    `/press/approvals/${id}`, config,
  )
  const { approvalId, version } = data.approval
  await api.post(
    `/press/approvals/${id}/approve`, { approvalId, version, confirmed: true }, config,
  ).catch(() => undefined)
}

async function openRevise() {
  mountPress(revisePath(MOCK_PUBLISHED_RELEASE_AUTHOR.id))
  await screen.findByTestId('revise-panel')
}

/** A colleague posts an update while this sheet is open; ours is then refused. */
async function reviseConflict() {
  await openRevise()
  const current = await fetchRelease(MOCK_PUBLISHED_RELEASE_AUTHOR.id)
  const fields = { ...fieldsFromRelease(current, MOCK_KESTREL_ORG), headline: 'Theirs' }
  await reviseRelease(current.id, {
    note: 'Colleague change',
    fields: toWriteRequest(fields, MOCK_KESTREL_ORG, current.version, attachedAltOf(current)),
  })
  await userEvent.type(headline(), ' mine')
  await userEvent.click(screen.getByRole('button', { name: 'Update release' }))
  const dialog = await screen.findByRole('dialog')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Post update' }))
  await screen.findByTestId('revise-conflict')
}

/** The sheet's own date, and its `datetime`. */
const TODAY = ['2026-12-02T16:05:00.000Z', 'DEC 2, 2026']
const SAVED_AT = '10:05 AM'
/** The wire record and return banner: Dec 2, submitted / returned / resubmitted. */
const SUBMITTED = ['Dec 2, 2026', '3:40 PM']
const RETURNED_TIMES = ['Dec 2, 2026', '3:05 PM', '3:12 PM']
const EMBARGO_PICKER = ['2026-12-02T10:05', '2026-12-02T10:20']
const EMBARGO_LINE = ['Dec 2, 2026', '10:20 AM']

interface Surface {
  readonly name: string
  readonly arrange: () => Promise<void>
  /** EVERY time-like string on the page, all scenario time. */
  readonly timestamps: readonly string[]
  /** State chips and notices that must be icon plus text; omitted where there are none. */
  readonly chips?: () => readonly Element[]
  /** The page's polite regions, when not the composer's accepted two. */
  readonly regions?: readonly string[]
}

const autosaveChip = () => screen.getByTestId('autosave-status')

const COMPOSER_SURFACES: readonly Surface[] = [
  {
    name: 'empty sheet',
    arrange: async () => mount(),
    timestamps: TODAY,
    chips: () => [autosaveChip()],
  },
  {
    name: 'attachment added',
    arrange: async () => {
      mount()
      await writeHeadline()
      await attachPdf()
      await saved()
    },
    timestamps: [...TODAY, SAVED_AT],
    chips: () => [autosaveChip()],
  },
  {
    name: 'embargo being chosen',
    arrange: async () => {
      mount()
      await chooseEmbargo()
    },
    timestamps: [...TODAY, SAVED_AT, ...EMBARGO_PICKER, ...EMBARGO_LINE],
    chips: () => [autosaveChip(), screen.getByTestId('release-line')],
  },
  {
    name: 'embargo confirm sheet',
    arrange: async () => {
      mount()
      await chooseEmbargo()
      await userEvent.click(panel().getByRole('button', { name: 'Schedule release' }))
      await screen.findByRole('dialog')
    },
    timestamps: [...TODAY, SAVED_AT, ...EMBARGO_PICKER, ...EMBARGO_LINE],
    chips: () => [screen.getByTestId('release-line')],
  },
  {
    name: 'scheduled (embargoed)',
    arrange: async () => {
      mount()
      await chooseEmbargo()
      await confirm('Schedule release', 'Schedule release')
      await screen.findByTestId('scheduled-chip')
    },
    // 'Saved at 10:05 AM' stays in the save live region.
    timestamps: [...TODAY, SAVED_AT, ...EMBARGO_LINE, 'in 15m'],
    chips: () => [screen.getByTestId('scheduled-chip'), screen.getByTestId('release-line')],
  },
  {
    name: 'just published',
    arrange: async () => {
      mount()
      await writeHeadline()
      await confirm('Publish to the wire', 'Publish now')
      await screen.findByRole('heading', { name: 'Released to the wire' })
    },
    timestamps: [...TODAY, SAVED_AT],
    chips: () => [
      screen.getByRole('heading', { name: 'Released to the wire' }),
      screen.getByTestId('locked-note'),
    ],
  },
  {
    name: 'pending approval',
    arrange: async () => {
      mountPress(composeOf(MOCK_PENDING_RELEASE_AUTHOR.id))
      await screen.findByTestId('wire-record')
      await deskBadge()
    },
    // The wire record's submission line.
    timestamps: [...TODAY, ...SUBMITTED],
    chips: () => [
      screen.getByRole('heading', { name: 'Pending approval' }),
      screen.getByTestId('locked-note'),
    ],
  },
  {
    name: 'returned by an approver (banner and wire record)',
    arrange: async () => {
      mountPress(composeOf(MOCK_RETURNED_RELEASE_AUTHOR.id))
      await screen.findByTestId('returned-banner')
      await screen.findByTestId('wire-record')
      await deskBadge()
    },
    timestamps: [...TODAY, ...RETURNED_TIMES],
    chips: () => [within(screen.getByTestId('returned-banner')).getByRole('heading')],
  },
  {
    name: 'returned, then edited (the banner stays on the draft)',
    arrange: async () => {
      mountPress(composeOf(MOCK_RETURNED_RELEASE_AUTHOR.id))
      await screen.findByTestId('wire-record')
      await userEvent.type(headline(), '!')
      await saved()
      await screen.findByTestId('returned-banner')
      await deskBadge()
    },
    timestamps: [...TODAY, ...RETURNED_TIMES, SAVED_AT],
    chips: () => [within(screen.getByTestId('returned-banner')).getByRole('heading')],
  },
  {
    name: 'approved but not published',
    arrange: async () => {
      setApprovalMockPublish('refused')
      await approveInMock(MOCK_PENDING_RELEASE_AUTHOR.id)
      mountPress(composeOf(MOCK_PENDING_RELEASE_AUTHOR.id))
      await screen.findByTestId('standing-approval')
    },
    // Submitted 3:40 PM (the fixture), approved at the pinned scenario now.
    timestamps: [...TODAY, ...SUBMITTED, SAVED_AT],
    chips: () => [autosaveChip()],
  },
  {
    name: 'sheet open at EndEx',
    arrange: async () => {
      const { endExercise } = mountPress(composeOf(MOCK_RETURNED_RELEASE_AUTHOR.id))
      await screen.findByTestId('returned-banner')
      endExercise()
    },
    timestamps: [...TODAY, ...RETURNED_TIMES],
    chips: () => [screen.getByTestId('ended-notice')],
  },
  {
    name: 'compose opened after EndEx',
    arrange: async () => {
      mountPress('/press/compose', { ended: true })
      const state = await screen.findByTestId('composer-state-ended')
      expect(state.textContent).toContain('The exercise has ended')
    },
    timestamps: [],
    regions: ['press-page-announcer'],
  },
  {
    name: 'revise opened after EndEx',
    arrange: async () => {
      mountPress(revisePath(MOCK_PUBLISHED_RELEASE_AUTHOR.id), { ended: true })
      const state = await screen.findByTestId('composer-state-ended')
      expect(state.textContent).toContain('The exercise has ended')
    },
    timestamps: [],
    regions: ['press-page-announcer'],
  },
  {
    name: 'compose still opening',
    arrange: async () => {
      requested = breakReads(only('/press/orgs'), 'hang').hit
      await showState('/press/compose', 'loading')
    },
    timestamps: [],
    regions: ['press-page-announcer'],
  },
  {
    name: 'compose that did not load',
    arrange: async () => {
      breakReads(only('/press/orgs'), 500)
      await showState('/press/compose', 'error')
    },
    timestamps: [],
    regions: ['press-page-announcer'],
  },
  {
    name: 'compose for no organization (read only)',
    arrange: async () => {
      setPressMockScenario('noOrgs')
      await showState('/press/compose', 'readOnly')
    },
    timestamps: [],
    regions: ['press-page-announcer'],
  },
  {
    name: 'compose of an unknown draft',
    arrange: async () => {
      await showState('/press/compose/nope', 'notFound')
    },
    timestamps: [],
    regions: ['press-page-announcer'],
  },
  {
    name: 'draft still opening',
    arrange: async () => {
      requested = breakReads(only(`/press/releases/${MOCK_PENDING_RELEASE_AUTHOR.id}`), 'hang').hit
      await showState(composeOf(MOCK_PENDING_RELEASE_AUTHOR.id), 'loading')
    },
    timestamps: [],
    regions: ['press-page-announcer'],
  },
  {
    name: 'draft that did not load',
    arrange: async () => {
      breakReads(only(`/press/releases/${MOCK_PENDING_RELEASE_AUTHOR.id}`), 500)
      await showState(composeOf(MOCK_PENDING_RELEASE_AUTHOR.id), 'error')
    },
    timestamps: [],
    regions: ['press-page-announcer'],
  },
  {
    name: 'revise still opening',
    arrange: async () => {
      requested = breakReads(only(`/press/releases/${MOCK_PUBLISHED_RELEASE_AUTHOR.id}`), 'hang').hit
      await showState(revisePath(MOCK_PUBLISHED_RELEASE_AUTHOR.id), 'loading')
    },
    timestamps: [],
    regions: ['press-page-announcer'],
  },
  {
    name: 'revise that did not load',
    arrange: async () => {
      breakReads(only(`/press/releases/${MOCK_PUBLISHED_RELEASE_AUTHOR.id}`), 500)
      await showState(revisePath(MOCK_PUBLISHED_RELEASE_AUTHOR.id), 'error')
    },
    timestamps: [],
    regions: ['press-page-announcer'],
  },
  {
    name: 'revise of an unknown release',
    arrange: async () => {
      await showState('/press/compose/nope/revise', 'notFound')
    },
    timestamps: [],
    regions: ['press-page-announcer'],
  },
  {
    name: 'revise sheet',
    arrange: async () => openRevise(),
    timestamps: TODAY,
    chips: () => [screen.getByTestId('revise-note')],
  },
  {
    name: 'revise confirm dialog',
    arrange: async () => {
      await openRevise()
      await userEvent.type(headline(), '!')
      await userEvent.click(screen.getByRole('button', { name: 'Update release' }))
      await screen.findByRole('dialog')
    },
    // The marker note: "Updated 10:05 AM".
    timestamps: [...TODAY, '10:05 AM'],
    chips: () => [screen.getByTestId('revise-note')],
  },
  {
    name: 'revise: a colleague updated first',
    arrange: async () => reviseConflict(),
    timestamps: TODAY,
    chips: () => [within(screen.getByTestId('revise-conflict'))
      .getByRole('heading', { name: 'Someone else updated this release' })],
  },
  {
    name: 'revise: their version loaded, unsent changes listed',
    arrange: async () => {
      await reviseConflict()
      await userEvent.click(screen.getByRole('button', { name: 'Load their version' }))
      await screen.findByTestId('revise-unsent')
    },
    timestamps: TODAY,
    chips: () => [screen.getByTestId('revise-note')],
  },
  {
    name: 'reopened published release',
    arrange: async () => mount({ initialRelease: MOCK_PUBLISHED_RELEASE_AUTHOR }),
    timestamps: TODAY,
    chips: () => [screen.getByTestId('locked-note')],
  },
]

describe('the timestamp collector (non-vacuity)', () => {
  it('finds wall-clock, relative and attribute times', () => {
    const root = document.createElement('div')
    root.innerHTML = '<p>Jul 19, 2031 at 6:47\u202fPM</p><p>3h ago</p>'
      + '<time datetime="2031-07-19T23:47:00Z">x</time>'
    expect(timestampsIn(root))
      .toEqual(['2031-07-19T23:47:00Z', '3h ago', '6:47 PM', 'Jul 19, 2031'])
  })

  it.each<[string, string[]]>([
    ['7/19/2031', ['7/19/2031']],
    ['19 July 2031', ['19 July 2031']],
    ['at 6 PM', ['6 PM']],
    ['Posted yesterday', ['yesterday']],
    ['due in 2 days', ['in 2 days']],
    ['2 weeks ago', ['2 weeks ago']],
    ['an hour ago', ['an hour ago']],
    ['Open 10:05-10:20', ['10:05', '10:20']],
    ['2026-12-02T14:25:00-06:00', ['2026-12-02T14:25:00-06:00']],
    ['2200 Harbor Road, 5 Marina Way, call 404-555-0142', []],
    ['Route 6 may reopen', []],
    ['3 May and MAY 4', ['3 May', 'MAY 4']],
    ['waiting 12m and waiting 2h 5m', ['waiting 12m', 'waiting 2h 5m']],
  ])('reads %s', (text, expected) => {
    const root = document.createElement('div')
    root.textContent = text
    expect(timestampsIn(root)).toEqual(expected)
  })
})

describe.each(COMPOSER_SURFACES)('composer: $name', { timeout: 20_000 }, ({
  arrange, timestamps, regions,
}) => {
  it('has no serious or critical axe violations', async () => {
    await arrange()
    expect(await seriousAxeViolations(document.body)).toEqual([])
  })

  it('shows scenario time only', async () => {
    await arrange()
    expect(timestampsIn(document.body)).toEqual([...new Set(timestamps)].sort())
  })

  it('is participant UI: no MUI, FontAwesome icons only', async () => {
    await arrange()
    expect(foreignUi(document.body)).toEqual([])
  })

  it('has only its accepted polite regions', async () => {
    await arrange()
    const expected = regions ?? ['autosave-live', 'composer-live']
    expect(politeRegions(document.body)).toEqual(expected)
    // And still, a moment later: a second region may mount late. 50 ms catches a region mounted
    // on the next tick or by an effect, not one behind a slow timer.
    await act(async () => { await new Promise(done => setTimeout(done, 50)) })
    expect(politeRegions(document.body)).toEqual(expected)
  })
})

describe.each(COMPOSER_SURFACES.filter(surface => surface.chips !== undefined))(
  'composer: $name: state chips',
  ({ arrange, chips }) => {
    it('marks state with an icon and words, never colour alone', async () => {
      await arrange()
      const found = chips?.() ?? []
      expect(found.length).toBeGreaterThan(0)
      for (const chip of found) expect(iconAndText(chip)).toEqual({ icon: true, text: true })
    })
  },
)

describe('live regions (NFR-001)', () => {
  const region = (testId: string) => {
    const node = screen.getByTestId(testId)
    expect(node.getAttribute('role')).toBe('status')
    expect(node.getAttribute('aria-live')).toBe('polite')
    return node.textContent?.replace(/\u00a0/g, ' ').trim()
  }

  it('both exist, empty, before anything happens', () => {
    mount()
    expect(region('composer-live')).toBe('')
    expect(region('autosave-live')).toBe('')
  })

  it('announces the first save and the attachment', async () => {
    mount()
    await writeHeadline()
    await waitFor(() => expect(region('autosave-live')).toBe('Saved at 10:05 AM'))
    await attachPdf()
    await waitFor(() => expect(region('composer-live')).toMatch(/^Attached plan\.pdf\./))
  })

  it('announces a failed save', async () => {
    vi.spyOn(api, 'post').mockRejectedValueOnce(axiosError(500))
    mount()
    await userEvent.type(headline(), 'S')
    await waitFor(() => expect(region('autosave-live')).toMatch(/^Not saved\./))
  })

  it('announces scheduled, then the cancelled embargo', async () => {
    mount()
    await chooseEmbargo()
    await confirm('Schedule release', 'Schedule release')
    await waitFor(() => expect(region('composer-live'))
      .toBe('Scheduled. Embargoed until Dec 2, 2026, 10:20 AM CST.'))
    await confirm('Cancel embargo', 'Cancel embargo')
    await waitFor(() => expect(region('composer-live'))
      .toBe('Embargo cancelled. This release is a draft again.'))
  })

  it('announces the release to the wire', async () => {
    mount()
    await writeHeadline()
    await confirm('Publish to the wire', 'Publish now')
    await waitFor(() => expect(region('composer-live')).toMatch(/^Released to the wire\./))
  })
})

describe('keyboard only: type, paste, headline, embargo, confirm', () => {
  it('schedules a release without a pointer', async () => {
    const user = userEvent.setup()
    const post = vi.spyOn(api, 'post')
    mount()

    const dateline = screen.getByRole('textbox', { name: 'Dateline' })
    await tabTo(user, () => dateline)
    await user.keyboard('FAIRHAVEN, Ga.')
    await tabTo(user, headline)
    await user.keyboard('Shelters open tonight{Enter}')
    const body = screen.getByTestId('release-body-editable')
    expect(document.activeElement).toBe(body)
    await user.paste('Two shelters are open.')
    expect(body.textContent).toBe('Two shelters are open.')

    await tabTo(user, () => panel().getByRole('radio', { name: 'Release now' }))
    await user.keyboard('{ArrowDown}')
    expect(panel().getByRole<HTMLInputElement>('radio', { name: /Embargo until/ }).checked)
      .toBe(true)
    await tabTo(user, () => panel().getByLabelText(/Embargo lifts/))
    await saved()

    const open = panel().getByRole('button', { name: 'Schedule release' })
    await tabTo(user, () => open)
    await user.keyboard('{Enter}')
    const dialog = await screen.findByRole('dialog')
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true))
    const send = within(dialog).getByRole('button', { name: 'Schedule release' })
    if (document.activeElement !== send) await tabTo(user, () => send, 4)
    await user.keyboard('{Enter}')

    const done = await screen.findByRole('heading', { name: 'Embargoed' })
    await waitFor(() => expect(document.activeElement).toBe(done))
    const scheduled = post.mock.calls.filter(call => call[0].endsWith('/schedule'))
    expect(scheduled).toHaveLength(1)
    expect(scheduled[0]?.[1]).toMatchObject({ scenarioTime: '2026-12-02T10:20:00-06:00' })
  })

  it('Escape closes the confirm sheet, sends nothing and returns focus', async () => {
    const user = userEvent.setup()
    const post = vi.spyOn(api, 'post')
    mount()
    await tabTo(user, headline)
    await user.keyboard('Shelters open')
    await saved()
    const open = panel().getByRole('button', { name: 'Publish to the wire' })
    await tabTo(user, () => open)
    await user.keyboard('{Enter}')
    await screen.findByRole('dialog')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(open))
    expect(post.mock.calls.filter(call => call[0].endsWith('/publish'))).toEqual([])
  })
})
