/**
 * Story 08 ACs: now / embargo in scenario time, the sheet-line flip, the SCHEDULED chip,
 * cross-post (off by default, live card), the ONE confirm sheet, cancel embargo, approval,
 * results and refusals (409 / 202 / 429 / no answer), flush-before-confirm, a11y. The real
 * composer, autosave, panel and press mock run; transport failures are spied on the client.
 */
import { describe, expect, it, vi, type MockInstance } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { AxiosError } from 'axios'
import type { QueryClient } from '@tanstack/react-query'
import userEvent from '@testing-library/user-event'
import { api } from '@/core/services/api'
import * as tokenStore from '@/core/auth/tokenStore'
import { setExerciseClock } from '@/core/clock'
import { axiosError } from '@/features/channels/data/dataTestUtils'
import { seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import {
  MOCK_CROSS_POST_TOO_LONG,
  MOCK_EMBARGOED_RELEASE_AUTHOR,
  MOCK_EMBARGO_PAST,
  MOCK_HARBOR_ORG,
  MOCK_KESTREL_ORG,
  MOCK_PENDING_RELEASE_AUTHOR,
  MOCK_PUBLISHED_RELEASE_AUTHOR,
  MOCK_RETURNED_RELEASE_AUTHOR,
  pressMockAdapter,
  setPublishMockRateLimit,
} from '../../mocks'
import type { ReleaseAuthorDto } from '../../contract'
import {
  ReleaseComposer,
  type ComposerSlotContext,
  type ReleaseComposerProps,
} from '../sheet/ReleaseComposer'
import {
  installComposerHarness,
  renderWithProviders,
} from '../sheet/testing/composerTestUtils'
import { PublishPanel } from './PublishPanel'

vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'America/New_York' }),
}))

installComposerHarness()

function mount(props: Partial<ReleaseComposerProps> = {}) {
  return renderWithProviders(
    <ReleaseComposer
      orgs={[MOCK_KESTREL_ORG]}
      initialRelease={null}
      debounceMs={15}
      publishPanel={context => <PublishPanel context={context} previewDebounceMs={20} />}
      {...props}
    />,
  )
}

/** A decision on the open request, posted straight to the mock (another approver). */
async function decideInMock(id: string, verb: 'approve' | 'return', body: object) {
  const config = { adapter: pressMockAdapter }
  const { data } = await api.get<{ approval: { approvalId: string } }>(
    `/press/approvals/${id}`, config,
  )
  await api.post(
    `/press/approvals/${id}/${verb}`, { approvalId: data.approval.approvalId, ...body }, config,
  )
}

const panel = () => within(screen.getByTestId('publish-panel'))
const headline = () => screen.getByRole('textbox', { name: 'Headline' })
const dialog = () => screen.getByRole('dialog')
const releaseLine = () => screen.getByTestId('release-line').textContent
const verbCalls = (post: MockInstance<typeof api.post>) =>
  post.mock.calls
    .filter(call => /\/(publish|schedule|unschedule)$/.test(call[0]))
    .map(call => ({ url: call[0], body: call[1] as Record<string, unknown> }))

/** F3: seeds the wire's drafts cache with the saved draft on the sheet (and another); its id. */
function seedDrafts(client: QueryClient): string {
  const [saved] = client.getQueryCache().findAll({ queryKey: ['press', 'ex-1', 'release'] })
    .map(query => query.state.data as ReleaseAuthorDto | undefined)
    .filter((release): release is ReleaseAuthorDto => release !== undefined)
  if (saved === undefined) throw new Error('no saved draft')
  client.setQueryData(['press', 'ex-1', 'drafts'], [saved, { ...saved, id: 'other-draft' }])
  return saved.id
}

const draftIds = (client: QueryClient) =>
  client.getQueryData<readonly ReleaseAuthorDto[]>(['press', 'ex-1', 'drafts'])?.map(r => r.id) ?? []

async function typeHeadline(text = 'Shelters open tonight') {
  await userEvent.type(headline(), text)
}

async function openConfirm(name = 'Publish to the wire') {
  await userEvent.click(panel().getByRole('button', { name }))
  return screen.findByRole('dialog')
}

/** The version the mock holds for the release a verb was sent to. */
async function versionBefore(url: string, sent: unknown) {
  const id = url.split('/')[3] ?? ''
  const { data } = await api.get<{ version: number }>(
    `/press/releases/${id}`, { adapter: pressMockAdapter },
  )
  // The verb bumped it once, so the version sent was the one saved.
  expect(sent).toBe(data.version - 1)
}

/** Fails only the publish verbs, `times` times; everything else reaches the mock. */
function failVerb(verb: string, error: unknown, times = 1) {
  const real = api.post.bind(api)
  let left = times
  return vi.spyOn(api, 'post').mockImplementation((url, body, config) => {
    if (url.endsWith(`/${verb}`) && left > 0) {
      left -= 1
      return Promise.reject(error)
    }
    return real(url, body, config)
  })
}

describe('the phone bar', () => {
  it('folds the options behind a disclosure that says what was decided', async () => {
    mount()
    const toggle = panel().getByRole('button', { name: 'Options: Release now \u00b7 No social post' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    await userEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    await userEvent.click(panel().getByRole('checkbox'))
    expect(toggle.textContent).toContain('Also post from @KestrelCountyEM')
  })
})

/** Answers every preview with `handle`; everything else reaches the mock. */
function previewHandle(handle: string | null) {
  const real = api.post.bind(api)
  vi.spyOn(api, 'post').mockImplementation(async (url, body, config) => {
    const response = await real<object>(url, body, config)
    if (!url.endsWith('/crosspost-preview')) return response
    return { ...response, data: { ...response.data, handle } }
  })
}

describe('timing (PRS-003, COR-053)', () => {
  it('offers now or embargo; the picker defaults to scenario now + 15 min in the exercise zone', async () => {
    mount()
    expect(panel().getByRole<HTMLInputElement>('radio', { name: 'Release now' }).checked).toBe(true)
    expect(releaseLine()).toBe('For immediate release')
    await userEvent.click(panel().getByRole('radio', { name: /Embargo until/ }))
    const picker = panel().getByLabelText<HTMLInputElement>('Embargo lifts (scenario time, EST)')
    expect(picker.type).toBe('datetime-local')
    // 16:05Z is 11:05 in New York; the wall clock (2031) is never read.
    expect(picker.value).toBe('2026-12-02T11:20')
    expect(picker.min).toBe('2026-12-02T11:05')
    expect(releaseLine()).toBe(' Embargoed \u2014 hold until Dec 2, 2026, 11:20 AM EST')
    await userEvent.click(panel().getByRole('radio', { name: 'Release now' }))
    expect(releaseLine()).toBe('For immediate release')
  })

  it('flips the line back when the time is cleared, and blocks a blank or past time', async () => {
    mount()
    await typeHeadline()
    await userEvent.click(panel().getByRole('radio', { name: /Embargo until/ }))
    const picker = panel().getByLabelText(/Embargo lifts/)
    const button = panel().getByRole('button', { name: 'Schedule release' })
    fireEvent.change(picker, { target: { value: '' } })
    expect(releaseLine()).toBe('For immediate release')
    expect(button.getAttribute('aria-disabled')).toBe('true')
    expect(panel().getByText('Choose the date and time the embargo lifts.')).toBeTruthy()
    fireEvent.change(picker, { target: { value: '2026-12-02T11:00' } })
    expect(panel().getByText(/That time has passed/)).toBeTruthy()
    await userEvent.click(button)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('schedules with an offset scenario time, shows the chip and the line, and announces', async () => {
    const post = vi.spyOn(api, 'post')
    mount()
    await typeHeadline()
    await userEvent.click(panel().getByRole('radio', { name: /Embargo until/ }))
    await openConfirm('Schedule release')
    expect(within(dialog()).getByText('Embargoed until Dec 2, 2026, 11:20 AM EST')).toBeTruthy()
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Schedule release' }))
    await waitFor(() => expect(panel().getByRole('heading', { name: 'Embargoed' })).toBeTruthy())
    expect(verbCalls(post)).toEqual([expect.objectContaining({
      body: {
        confirmed: true,
        version: expect.any(Number),
        scenarioTime: '2026-12-02T11:20:00-05:00',
        crossPost: null,
      },
    })])
    const [sent] = verbCalls(post)
    await versionBefore(sent?.url ?? '', sent?.body.version)
    expect(screen.getByTestId('scheduled-chip').textContent).toContain('releases in 15m')
    expect(releaseLine()).toContain('hold until Dec 2, 2026, 11:20 AM EST')
    expect(screen.getByTestId('composer-live').textContent).toContain('Scheduled. Embargoed until')
    expect(document.activeElement).toBe(panel().getByRole('heading', { name: 'Embargoed' }))
  })

  it('counts down on the scenario clock: frozen stays put, a jump moves it', () => {
    let epoch = Date.parse('2026-12-03T11:41:00Z')
    const listeners = new Set<() => void>()
    setExerciseClock({
      scenarioNow: () => new Date(epoch),
      subscribe: listener => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    })
    mount({ initialRelease: MOCK_EMBARGOED_RELEASE_AUTHOR })
    const chip = () => screen.getByTestId('scheduled-chip').textContent
    expect(chip()).toContain('releases in 19m')
    // Frozen: wall time passes, scenario time does not.
    vi.setSystemTime(Date.parse('2032-06-01T00:00:00Z'))
    act(() => listeners.forEach(listener => listener()))
    expect(chip()).toContain('releases in 19m')
    epoch = Date.parse('2026-12-03T11:55:00Z')
    act(() => listeners.forEach(listener => listener()))
    expect(chip()).toContain('releases in 5m')
  })
})

describe('cross-post (D4-004)', () => {
  it('is unchecked by default, names the handle, and shows an editable post and the live card', async () => {
    mount()
    const box = panel().getByRole<HTMLInputElement>('checkbox', {
      name: 'Also post from @KestrelCountyEM',
    })
    expect(box.checked).toBe(false)
    expect(screen.queryByTestId('crosspost-card')).toBeNull()
    await userEvent.click(box)
    expect(screen.getByTestId('crosspost-card-pending').textContent).toMatch(/once your release is saved/)
    await typeHeadline()
    const card = await screen.findByTestId('crosspost-card')
    await waitFor(() => expect(card.textContent).toContain('Shelters open tonight'))
    const text = panel().getByRole<HTMLTextAreaElement>('textbox', { name: 'Post text' })
    expect(text.value).toBe('Shelters open tonight')
    fireEvent.change(text, { target: { value: '\u{1F6A8}'.repeat(281) } })
    expect(panel().getByText(/Too long by 1\./)).toBeTruthy()
    expect(panel().getByRole('button', { name: 'Publish to the wire' }).getAttribute('aria-disabled'))
      .toBe('true')
    fireEvent.change(text, { target: { value: '\u{1F6A8}'.repeat(280) } })
    expect(panel().getByRole('button', { name: 'Publish to the wire' }).getAttribute('aria-disabled'))
      .toBe('false')
  })

  it('never blocks release when the preview fails', async () => {
    failVerb('crosspost-preview', axiosError(429), 99)
    mount()
    await typeHeadline()
    await userEvent.click(panel().getByRole('checkbox'))
    await screen.findByText('The link card could not be loaded. You can still release.')
    await openConfirm()
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Publish now' }))
    await screen.findByRole('heading', { name: 'Released to the wire' })
  })

  it('debounces the preview while the draft keeps saving', async () => {
    const post = vi.spyOn(api, 'post')
    mount({
      publishPanel: context => <PublishPanel context={context} previewDebounceMs={400} />,
    })
    await userEvent.click(panel().getByRole('checkbox'))
    await typeHeadline('A much longer headline typed quickly')
    await screen.findByTestId('crosspost-card')
    const previews = post.mock.calls.filter(call => call[0].endsWith('/crosspost-preview'))
    expect(previews.length).toBeLessThanOrEqual(2)
  })

  it('names the handle the preview answers, not the org\'s paired one', async () => {
    previewHandle('@KestrelAlerts')
    mount()
    await typeHeadline()
    await userEvent.click(panel().getByRole('checkbox'))
    await panel().findByRole('checkbox', { name: 'Also post from @KestrelAlerts' })
    await openConfirm()
    expect(within(dialog()).getByText('@KestrelAlerts: \u201cShelters open tonight\u201d')).toBeTruthy()
  })

  it('warns that the post will be skipped when the preview has no handle', async () => {
    previewHandle(null)
    mount()
    await typeHeadline()
    await userEvent.click(panel().getByRole('checkbox'))
    await panel().findByText(/the social post will be skipped/)
    await openConfirm()
    expect(within(dialog()).getByText('Will be skipped: \u201cShelters open tonight\u201d')).toBeTruthy()
    expect(within(dialog()).getByText(/the social post will be skipped/)).toBeTruthy()
  })

  it('swaps the handle and the card with Releasing as, before the first save', async () => {
    mount({ orgs: [MOCK_KESTREL_ORG, { ...MOCK_HARBOR_ORG, pairedHandle: '@HarborPointFR' }] })
    await userEvent.click(panel().getByRole('checkbox', { name: 'Also post from @KestrelCountyEM' }))
    await userEvent.click(screen.getByRole('button', { name: /Releasing as/ }))
    await userEvent.click(screen.getByRole('menuitemradio', { name: /Harbor Point Fire Rescue/ }))
    expect(panel().getByRole<HTMLInputElement>('checkbox', {
      name: 'Also post from @HarborPointFR',
    }).checked).toBe(true)
    await typeHeadline()
    const card = await screen.findByTestId('crosspost-card')
    await waitFor(() => expect(card.textContent).toContain('Harbor Point Fire Rescue'))
    expect(card.textContent).not.toContain('Kestrel')
  })

  it('is unavailable, with the reason, for an org with no social account', () => {
    mount({ orgs: [MOCK_HARBOR_ORG] })
    expect(panel().getByRole<HTMLInputElement>('checkbox').disabled).toBe(true)
    expect(panel().getByText('This organization has no social account to post from.')).toBeTruthy()
  })
})

describe('the one confirm gate (D4-002)', () => {
  it('restates org, headline, timing and no social post; cancel and Escape send nothing', async () => {
    const post = vi.spyOn(api, 'post')
    mount()
    await typeHeadline()
    const trigger = panel().getByRole('button', { name: 'Publish to the wire' })
    await openConfirm()
    const box = within(dialog())
    expect(dialog().getAttribute('aria-modal')).toBe('true')
    expect(dialog().getAttribute('aria-labelledby')).toBeTruthy()
    for (const text of ['Kestrel County EM', 'Shelters open tonight', 'Now', 'No social post']) {
      expect(box.getByText(text)).toBeTruthy()
    }
    expect(document.activeElement).toBe(dialog())
    // Trapped: Tab cycles inside.
    await userEvent.tab()
    await userEvent.tab()
    await userEvent.tab()
    expect(dialog().contains(document.activeElement)).toBe(true)
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger)
    await openConfirm()
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Keep editing' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(verbCalls(post)).toEqual([])
  })

  it('confirming sends confirmed: true once, with the post as restated; no second dialog', async () => {
    const post = vi.spyOn(api, 'post')
    mount()
    await typeHeadline()
    await userEvent.click(panel().getByRole('checkbox'))
    await openConfirm()
    expect(within(dialog()).getByText('@KestrelCountyEM: \u201cShelters open tonight\u201d')).toBeTruthy()
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Publish now' }))
    await screen.findByRole('heading', { name: 'Released to the wire' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(verbCalls(post)).toEqual([expect.objectContaining({
      body: {
        confirmed: true,
        version: expect.any(Number),
        crossPost: { text: 'Shelters open tonight' },
      },
    })])
    const [sent] = verbCalls(post)
    await versionBefore(sent?.url ?? '', sent?.body.version)
    expect(panel().getByRole('link', { name: 'View the release' }).getAttribute('href'))
      .toBe('/press/kestrel-county-em/shelters-open-tonight')
    expect(screen.getByTestId('post-outcome').textContent)
      .toBe('Social post: posted from @KestrelCountyEM.')
    expect(screen.getByTestId('composer-live').textContent).toContain('Released to the wire.')
  })

  it('F3: drops the released draft from the cached "Your drafts" and reads it again', async () => {
    const { client } = mount()
    await typeHeadline()
    await openConfirm()
    const id = seedDrafts(client)
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Publish now' }))
    await screen.findByRole('heading', { name: 'Released to the wire' })
    expect(draftIds(client)).not.toContain(id)
    expect(draftIds(client)).toContain('other-draft')
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['press', 'ex-1', 'drafts'] })
  })

  it('builds the default post from the saved headline, not the one at click time', async () => {
    const post = vi.spyOn(api, 'post')
    const real = api.put.bind(api)
    let letGo: () => void = () => {}
    const held = new Promise<void>(resolve => { letGo = resolve })
    mount()
    await typeHeadline()
    await userEvent.click(panel().getByRole('checkbox'))
    await waitFor(() => expect(screen.getByTestId('autosave-status').textContent).toMatch(/^Saved/))
    vi.spyOn(api, 'put').mockImplementation(async (url, body, config) => {
      await held
      return real(url, body, config)
    })
    fireEvent.change(headline(), { target: { value: 'First edit' } })
    await userEvent.click(panel().getByRole('button', { name: 'Publish to the wire' }))
    // Busy while the save is slow, and a second press does nothing.
    const busy = panel().getByRole('button', { name: 'Saving\u2026' })
    expect(busy.getAttribute('aria-busy')).toBe('true')
    expect(busy.getAttribute('aria-disabled')).toBe('true')
    fireEvent.change(headline(), { target: { value: 'Second edit' } })
    letGo()
    await screen.findByRole('dialog')
    expect(within(dialog()).getByText('@KestrelCountyEM: \u201cSecond edit\u201d')).toBeTruthy()
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Publish now' }))
    await screen.findByRole('heading', { name: 'Released to the wire' })
    expect(verbCalls(post)[0]?.body.crossPost).toEqual({ text: 'Second edit' })
  })

  it('links the time reason to the picker, also when another reason is shown first', async () => {
    mount()
    await userEvent.click(panel().getByRole('radio', { name: /Embargo until/ }))
    const picker = panel().getByLabelText(/Embargo lifts/)
    fireEvent.change(picker, { target: { value: '2026-12-02T10:00' } })
    const described = () =>
      document.getElementById(picker.getAttribute('aria-describedby') ?? '')?.textContent
    expect(panel().getByText('Add a headline to release this.')).toBeTruthy()
    expect(described()).toMatch(/That time has passed/)
    await typeHeadline()
    expect(described()).toMatch(/That time has passed/)
  })

  it('flushes an edit still inside the debounce, so the saved copy is what is restated', async () => {
    const post = vi.spyOn(api, 'post')
    mount({ debounceMs: 60_000 })
    fireEvent.change(headline(), { target: { value: 'Typed a moment ago' } })
    await openConfirm()
    expect(post.mock.calls[0]?.[0]).toBe('/press/releases')
    expect(within(dialog()).getByText('Typed a moment ago')).toBeTruthy()
  })

  it('refuses when the flush fails: no sheet, nothing published', async () => {
    const post = vi.spyOn(api, 'post').mockRejectedValue(axiosError(500))
    mount({ debounceMs: 60_000 })
    fireEvent.change(headline(), { target: { value: 'Cannot save' } })
    await userEvent.click(panel().getByRole('button', { name: 'Publish to the wire' }))
    await screen.findByTestId('publish-problem')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByTestId('publish-problem').textContent).toMatch(/nothing was sent/)
    expect(verbCalls(post)).toEqual([])
  })

  it('refuses when another tab changed who is signed in', async () => {
    const post = vi.spyOn(api, 'post')
    mount({ initialRelease: MOCK_EMBARGOED_RELEASE_AUTHOR })
    vi.spyOn(tokenStore, 'isPageIdentityCurrent').mockReturnValue(false)
    await userEvent.click(panel().getByRole('button', { name: 'Cancel embargo' }))
    await screen.findByTestId('publish-problem')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(verbCalls(post)).toEqual([])
  })

  it('is blocked, with the reason, with no headline and while the draft is not saved', async () => {
    vi.spyOn(api, 'post').mockRejectedValue(axiosError(400))
    mount()
    const button = panel().getByRole('button', { name: 'Publish to the wire' })
    expect(button.getAttribute('aria-disabled')).toBe('true')
    expect(panel().getByText('Add a headline to release this.')).toBeTruthy()
    await typeHeadline()
    await panel().findByText(/latest changes are not saved/)
    expect(button.getAttribute('aria-disabled')).toBe('true')
  })

  it('warns about an image that has no description and so is not released', async () => {
    mount({
      publishPanel: context => (
        <PublishPanel context={{ ...context, heldImageCount: 1 }} />
      ),
    })
    expect(panel().getByText(/1 image has no description/)).toBeTruthy()
  })
})

describe('cancel embargo (D4-002)', () => {
  it('confirms once, names the audit trace, then returns to a draft', async () => {
    const post = vi.spyOn(api, 'post')
    mount({ initialRelease: MOCK_EMBARGOED_RELEASE_AUTHOR })
    expect(releaseLine()).toContain('hold until Dec 3, 2026, 7:00 AM EST')
    await userEvent.click(panel().getByRole('button', { name: 'Cancel embargo' }))
    const box = within(await screen.findByRole('dialog'))
    expect(box.getByText('A record of the cancellation is kept on the wire.')).toBeTruthy()
    expect(box.queryByText('Approvers will be notified.')).toBeNull()
    await userEvent.click(box.getByRole('button', { name: 'Cancel embargo' }))
    await waitFor(() => expect(releaseLine()).toBe('For immediate release'))
    expect(verbCalls(post)).toEqual([expect.objectContaining({
      body: { confirmed: true, version: 2 },
    })])
    expect(panel().getByRole('button', { name: 'Publish to the wire' })).toBeTruthy()
    expect(screen.queryByTestId('scheduled-chip')).toBeNull()
    expect(screen.getByTestId('composer-live').textContent).toContain('Embargo cancelled')
    // The button that opened the sheet is gone: focus lands on the draft's primary action.
    expect(document.activeElement)
      .toBe(panel().getByRole('button', { name: 'Publish to the wire' }))
  })

  it('names the approvers when the gate is on', async () => {
    mount({
      orgs: [{ ...MOCK_KESTREL_ORG, approvalRequired: true }],
      initialRelease: MOCK_EMBARGOED_RELEASE_AUTHOR,
    })
    await userEvent.click(panel().getByRole('button', { name: 'Cancel embargo' }))
    expect(within(await screen.findByRole('dialog')).getByText('Approvers will be notified.')).toBeTruthy()
  })
})

describe('approval-aware', () => {
  it('submits for approval, says it is not public, then shows Pending approval (202)', async () => {
    mount({ orgs: [MOCK_HARBOR_ORG] })
    await typeHeadline()
    await openConfirm('Submit for approval')
    expect(within(dialog()).getByText(/not public yet/)).toBeTruthy()
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Submit for approval' }))
    await screen.findByRole('heading', { name: 'Pending approval' })
    expect(screen.getByTestId('locked-note').textContent).toMatch(/waiting for approval/)
    expect(screen.getByTestId('composer-live').textContent).toContain('Pending approval')
  })

  it('restates the timing and social post asked for, then shows them on the pending panel', async () => {
    previewHandle('@HarborPointFR')
    mount({ orgs: [{ ...MOCK_HARBOR_ORG, pairedHandle: '@HarborPointFR' }] })
    await typeHeadline()
    await userEvent.click(panel().getByRole('radio', { name: /Embargo until/ }))
    await userEvent.click(panel().getByRole('checkbox'))
    // The handle restated is the preview's, once it has loaded.
    await waitFor(() => expect(panel().getByTestId('crosspost-card')).toBeTruthy())
    await openConfirm('Submit for approval')
    const box = within(dialog())
    expect(box.getByText(/^Embargoed until Dec 2, 2026, 11:20 AM EST$/)).toBeTruthy()
    expect(dialog().textContent).toContain('@HarborPointFR')
    expect(box.getByText('Your timing and social post choices are kept and applied if it is approved.'))
      .toBeTruthy()
    expect(box.getByText(/a later change needs a new approval/)).toBeTruthy()
    await userEvent.click(box.getByRole('button', { name: 'Submit for approval' }))
    await screen.findByRole('heading', { name: 'Pending approval' })
    await waitFor(() => expect(screen.getByTestId('requested-line').textContent).toBe(
      'Requested: embargo until Dec 2, 2026, 11:20 AM EST; social post from @HarborPointFR.',
    ))
    expect(panel().getByText(/a later change needs a new approval/)).toBeTruthy()
    // The sheet itself is not embargoed until an approver says so.
    expect(releaseLine()).toBe('For immediate release')
  })

  it('restates "as soon as it is approved" and no social post', async () => {
    mount({ orgs: [MOCK_HARBOR_ORG] })
    await typeHeadline()
    await openConfirm('Submit for approval')
    expect(within(dialog()).getByText('As soon as it is approved')).toBeTruthy()
    expect(within(dialog()).getByText('No social post')).toBeTruthy()
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Submit for approval' }))
    await waitFor(() => expect(screen.getByTestId('requested-line').textContent)
      .toBe('Requested: release as soon as it is approved; no social post.'))
  })

  it('reads the timing and post choice from the record after a reload', async () => {
    mount({ orgs: [MOCK_HARBOR_ORG], initialRelease: MOCK_PENDING_RELEASE_AUTHOR })
    await waitFor(() => expect(screen.getByTestId('requested-line').textContent)
      .toBe('Requested: release as soon as it is approved; no social post.'))
    expect(screen.queryByTestId('requested-post')).toBeNull()
  })

  it('is held again, not refused, when the timing differs from what was approved', async () => {
    const id = MOCK_PENDING_RELEASE_AUTHOR.id
    const call = (path: string, body: object) =>
      api.post(path, body, { adapter: pressMockAdapter })
    const read = async () => (await api.get<ReleaseAuthorDto>(
      `/press/releases/${id}`, { adapter: pressMockAdapter },
    )).data
    await decideInMock(id, 'return', { note: 'Add the time.' })
    await call(`/press/releases/${id}/schedule`, {
      confirmed: true, version: (await read()).version,
      scenarioTime: '2026-12-02T12:00:00-05:00',
    })
    await decideInMock(id, 'approve', { confirmed: true, version: (await read()).version })
    await call(`/press/releases/${id}/unschedule`, {
      confirmed: true, version: (await read()).version,
    })
    mount({ orgs: [MOCK_HARBOR_ORG], initialRelease: await read() })
    await openConfirm('Submit for approval')
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Submit for approval' }))
    await screen.findByRole('heading', { name: 'Pending approval' })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('claims no social post when two requests differed and the record is silent', async () => {
    const realGet = api.get.bind(api)
    vi.spyOn(api, 'get').mockImplementation(async (url, config) => {
      if (url.endsWith('/audit')) throw axiosError(500)
      return realGet(url, config)
    })
    const realPost = api.post.bind(api)
    let dropped = false
    vi.spyOn(api, 'post').mockImplementation(async (url, body, config) => {
      if (url.endsWith('/publish') && !dropped) {
        dropped = true
        throw new AxiosError('Network Error')
      }
      return realPost(url, body, config)
    })
    mount({ orgs: [{ ...MOCK_HARBOR_ORG, pairedHandle: '@HarborPointFR' }] })
    await typeHeadline()
    const submit = async () => {
      await openConfirm('Submit for approval')
      await userEvent.click(within(dialog()).getByRole('button', { name: 'Submit for approval' }))
    }
    await userEvent.click(panel().getByRole('checkbox'))
    await submit()
    await screen.findByTestId('publish-problem')
    // The retry asks for no post; which of the two the server kept is not known.
    await userEvent.click(panel().getByRole('checkbox'))
    await submit()
    await screen.findByRole('heading', { name: 'Pending approval' })
    expect(screen.getByTestId('requested-line').textContent)
      .toBe('Requested: release as soon as it is approved.')
    expect(screen.queryByTestId('requested-post')).toBeNull()
  })

  it('refreshes the author\u2019s returned row after a submit', async () => {
    const { client } = mount({ orgs: [MOCK_HARBOR_ORG] })
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    await typeHeadline()
    await openConfirm('Submit for approval')
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Submit for approval' }))
    await screen.findByRole('heading', { name: 'Pending approval' })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['press', 'ex-1', 'returned'] })
  })

  it('F3: drops the submitted release from the cached "Your drafts"', async () => {
    const { client } = mount({ orgs: [MOCK_HARBOR_ORG] })
    await typeHeadline()
    await openConfirm('Submit for approval')
    const id = seedDrafts(client)
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Submit for approval' }))
    await screen.findByRole('heading', { name: 'Pending approval' })
    expect(draftIds(client)).not.toContain(id)
  })

  it('states the social post and its text from the record after a reload', async () => {
    const real = api.get.bind(api)
    vi.spyOn(api, 'get').mockImplementation(async (url, config) => {
      if (!url.endsWith('/audit')) return real(url, config)
      return {
        data: [{
          id: 'a1', kind: 'approval_requested', by: null,
          scenarioTime: '2026-12-02T09:53:00-06:00', note: null,
          timing: {
            action: 'publish', scheduledScenarioTime: null,
            crossPost: true, crossPostText: 'Shelter open at the armory.',
          },
        }],
      } as never
    })
    mount({
      orgs: [{ ...MOCK_HARBOR_ORG, pairedHandle: '@HarborPointFR' }],
      initialRelease: MOCK_PENDING_RELEASE_AUTHOR,
    })
    await waitFor(() => expect(screen.getByTestId('requested-line').textContent)
      .toBe('Requested: release as soon as it is approved; social post from @HarborPointFR.'))
    expect(screen.getByTestId('requested-post').textContent)
      .toBe('Social post text: Shelter open at the armory.')
  })

  it('a 409 saying it is already waiting shows that and the pending panel', async () => {
    mount({ orgs: [MOCK_HARBOR_ORG] })
    await typeHeadline()
    const real = api.post.bind(api)
    vi.spyOn(api, 'post').mockImplementation(async (url, body, config) => {
      if (!url.endsWith('/publish')) return real(url, body, config)
      const id = url.split('/')[3] ?? ''
      const { data } = await api.get<object>(`/press/releases/${id}`, { adapter: pressMockAdapter })
      throw axiosError(409, {
        detail: 'Not published: this release is waiting for approval.',
        item: { ...data, state: 'pending_approval' },
      })
    })
    await openConfirm('Submit for approval')
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Submit for approval' }))
    await screen.findByRole('heading', { name: 'Pending approval' })
    expect(screen.getByTestId('publish-problem').textContent)
      .toBe('Not published: this release is waiting for approval.')
  })

  describe('after submitting here, a decision ends "Pending approval"', () => {
    /** Submits through the panel (so it remembers the held version), then answers its context. */
    async function submitted(readsDraft: boolean) {
      let slot: ComposerSlotContext | null = null
      const real = api.post.bind(api)
      vi.spyOn(api, 'post').mockImplementation(async (url, body, config) => {
        const response = await real<{ release: object }>(url, body, config)
        if (!url.endsWith('/publish') || !readsDraft) return response
        const release = { ...response.data.release, state: 'draft' }
        return { ...response, data: { ...response.data, release } } as never
      })
      mount({
        orgs: [MOCK_HARBOR_ORG],
        publishPanel: context => {
          slot = context
          return <PublishPanel context={context} previewDebounceMs={20} />
        },
      })
      await typeHeadline()
      await openConfirm('Submit for approval')
      await userEvent.click(within(dialog()).getByRole('button', { name: 'Submit for approval' }))
      await screen.findByRole('heading', { name: 'Pending approval' })
      return () => {
        const context = slot as ComposerSlotContext | null
        if (context === null) throw new Error('no slot context')
        return context
      }
    }

    async function draftActionsAreBack() {
      await waitFor(() =>
        expect(screen.queryByRole('heading', { name: 'Pending approval' })).toBeNull())
      expect(panel().getByRole('button', { name: 'Submit for approval' })).toBeTruthy()
    }

    it('returned, when the hold read as a draft', async () => {
      const context = await submitted(true)
      const id = context().release?.id ?? ''
      // The mock is already pending, whatever the answer read as.
      await decideInMock(id, 'return', { note: 'Add the detour.' })
      const { data } = await api.get<ReleaseAuthorDto>(
        `/press/releases/${id}`, { adapter: pressMockAdapter },
      )
      expect([data.state, data.version]).toEqual(['returned', context().release?.version])
      act(() => context().adoptRelease(data))
      await draftActionsAreBack()
    })

    it('approved but not published: a draft at the same version', async () => {
      const context = await submitted(false)
      const held = context().release
      if (held === null) throw new Error('no release')
      expect(held.state).toBe('pending_approval')
      act(() => context().adoptRelease({ ...held, state: 'draft' }))
      await draftActionsAreBack()
    })
  })

  it('still says Pending approval when the 202 release reads as a draft', async () => {
    const real = api.post.bind(api)
    vi.spyOn(api, 'post').mockImplementation(async (url, body, config) => {
      const response = await real<{ release: object }>(url, body, config)
      if (!url.endsWith('/publish')) return response
      return { ...response, data: { ...response.data, release: { ...response.data.release, state: 'draft' } } }
    })
    mount({ orgs: [MOCK_HARBOR_ORG] })
    await typeHeadline()
    await openConfirm('Submit for approval')
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Submit for approval' }))
    await screen.findByRole('heading', { name: 'Pending approval' })
    expect(panel().queryByRole('button', { name: 'Submit for approval' })).toBeNull()
  })

  it('shows Pending approval for a release loaded in that state', () => {
    mount({ orgs: [MOCK_HARBOR_ORG], initialRelease: MOCK_PENDING_RELEASE_AUTHOR })
    expect(panel().getByRole('heading', { name: 'Pending approval' })).toBeTruthy()
    expect(panel().queryByRole('button')).toBeNull()
  })

  it('shows the permalink for a published release', () => {
    mount({ initialRelease: MOCK_PUBLISHED_RELEASE_AUTHOR })
    expect(panel().getByRole('link', { name: 'View the release' }).getAttribute('href'))
      .toBe(MOCK_PUBLISHED_RELEASE_AUTHOR.permalink)
  })
})

async function publishAndFail(error: unknown, times = 1) {
  const post = failVerb('publish', error, times)
  mount()
  await typeHeadline()
  await openConfirm()
  await userEvent.click(within(dialog()).getByRole('button', { name: 'Publish now' }))
  await screen.findByTestId('publish-problem')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect((headline() as HTMLTextAreaElement).value).toBe('Shelters open tonight')
  return post
}

const problem = () => screen.getByTestId('publish-problem').textContent

describe('refusals keep the sheet intact', () => {
  it('400: a readable message, never the server text', async () => {
    await publishAndFail(axiosError(400, { detail: 'send confirmed: true.' }))
    expect(problem()).toMatch(/could not accept this/)
    expect(problem()).not.toMatch(/confirmed/)
    expect(screen.getByTestId('composer-live').textContent).toContain('could not accept this')
  })

  it('409 with a moved release: opens the conflict prompt, and Keep mine can release again', async () => {
    const real = api.post.bind(api)
    let moved = false
    const post = vi.spyOn(api, 'post').mockImplementation(async (url, body, config) => {
      if (url.endsWith('/publish') && !moved) {
        moved = true
        // An org-mate saves first; the mock then refuses our version with the current copy.
        const id = url.split('/')[3] ?? ''
        const current = (await api.get(`/press/releases/${id}`, { adapter: pressMockAdapter })).data
        await api.put(
          `/press/releases/${id}`,
          { ...current, headline: 'Their headline' },
          { adapter: pressMockAdapter },
        )
      }
      return real(url, body, config)
    })
    mount()
    await typeHeadline()
    await openConfirm()
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Publish now' }))
    await screen.findByTestId('conflict-prompt')
    expect(problem()).toMatch(/changed since you reviewed it/)
    expect((headline() as HTMLTextAreaElement).value).toBe('Shelters open tonight')
    await userEvent.click(screen.getByRole('button', { name: 'Keep mine' }))
    await waitFor(() => expect(screen.queryByTestId('conflict-prompt')).toBeNull())
    await openConfirm()
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Publish now' }))
    await screen.findByRole('heading', { name: 'Released to the wire' })
    // The second attempt carries the version after the org-mate's save and "Keep mine".
    const [first, second] = verbCalls(post).map(call => Number(call.body.version))
    expect(second).toBe((first ?? 0) + 2)
  })

  it('409 on a release an org-mate locked: only their version can be loaded', async () => {
    failVerb('unschedule', axiosError(409, {
      item: { ...MOCK_EMBARGOED_RELEASE_AUTHOR, version: 9 },
    }))
    mount({ initialRelease: MOCK_EMBARGOED_RELEASE_AUTHOR })
    await userEvent.click(panel().getByRole('button', { name: 'Cancel embargo' }))
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel embargo' }),
    )
    await screen.findByTestId('conflict-prompt')
    expect(screen.queryByRole('button', { name: 'Keep mine' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Load their version' }))
    expect(panel().getByRole('button', { name: 'Cancel embargo' })).toBeTruthy()
  })

  it('409 on an untouched returned draft: Keep mine saves over it, never hangs', async () => {
    const id = MOCK_RETURNED_RELEASE_AUTHOR.id
    const url = `/press/releases/${id}`
    mount({ orgs: [MOCK_HARBOR_ORG], initialRelease: MOCK_RETURNED_RELEASE_AUTHOR })
    // An org-mate saves first.
    await api.put(
      url,
      { version: MOCK_RETURNED_RELEASE_AUTHOR.version, headline: 'Theirs' },
      { adapter: pressMockAdapter },
    )
    await openConfirm('Submit for approval')
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Submit for approval' }))
    await screen.findByTestId('conflict-prompt')
    // Everything typed here was saved, but they wrote over it: it now exists only on this sheet.
    const leave = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(leave)
    expect(leave.defaultPrevented).toBe(true)
    await userEvent.click(screen.getByRole('button', { name: 'Keep mine' }))
    await waitFor(() => expect(screen.getByTestId('autosave-status').textContent).toMatch(/^Saved at/))
    // The problem was about the conflict; resolving it clears the message.
    expect(screen.queryByTestId('publish-problem')).toBeNull()
    const { data } = await api.get<{ headline: string }>(url, { adapter: pressMockAdapter })
    expect(data.headline).toBe(MOCK_RETURNED_RELEASE_AUTHOR.headline)
  })

  it('409 where their copy IS the sheet: nothing to lose, so no warning', async () => {
    const id = MOCK_RETURNED_RELEASE_AUTHOR.id
    mount({ orgs: [MOCK_HARBOR_ORG], initialRelease: MOCK_RETURNED_RELEASE_AUTHOR })
    // A second tab saves exactly what this sheet holds.
    await api.put(
      `/press/releases/${id}`,
      { version: MOCK_RETURNED_RELEASE_AUTHOR.version },
      { adapter: pressMockAdapter },
    )
    await openConfirm('Submit for approval')
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Submit for approval' }))
    await screen.findByTestId('conflict-prompt')
    const leave = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(leave)
    expect(leave.defaultPrevented).toBe(false)
  })

  it('keeps "may or may not" through edits and background saves', async () => {
    await publishAndFail(new AxiosError('Network Error'))
    fireEvent.change(headline(), { target: { value: 'Edited after' } })
    await waitFor(() => expect(screen.getByTestId('autosave-status').textContent).toMatch(/^Saved/))
    expect(problem()).toMatch(/may or may not have gone out/)
  })

  const CONFIRM = { publish: 'Publish now', schedule: 'Schedule release' } as const

  async function send(verb: keyof typeof CONFIRM) {
    if (verb === 'publish') await openConfirm()
    else await openConfirm('Schedule release')
    await userEvent.click(within(dialog()).getByRole('button', { name: CONFIRM[verb] }))
  }

  async function chooseEmbargo() {
    await userEvent.click(panel().getByRole('radio', { name: /Embargo until/ }))
    fireEvent.change(panel().getByLabelText(/Embargo lifts/), {
      target: { value: '2027-12-02T10:00' },
    })
  }

  /**
   * The first `verb` request gets no answer and the immediate re-read still shows the draft.
   * `land()` then delivers that request to the server, as if it arrived late.
   */
  async function lose(verb: keyof typeof CONFIRM, crossPost: boolean) {
    const real = api.post.bind(api)
    const sent: { url: string, body: unknown }[] = []
    vi.spyOn(api, 'post').mockImplementation(async (url, body, config) => {
      if (url.endsWith(`/${verb}`) && sent.length === 0) {
        sent.push({ url, body })
        throw new AxiosError('Network Error')
      }
      return real(url, body, config)
    })
    mount()
    await typeHeadline()
    if (crossPost) await userEvent.click(panel().getByRole('checkbox'))
    if (verb === 'schedule') await chooseEmbargo()
    await send(verb)
    await screen.findByTestId('publish-problem')
    expect(problem()).toMatch(/may or may not have gone out/)
    const url = (sent[0]?.url ?? '').replace(/\/(publish|schedule)$/, '')
    return {
      url,
      land: () => real(sent[0]?.url ?? '', sent[0]?.body, { adapter: pressMockAdapter }),
      /** An org-mate (or a second tab) saves over whatever the server holds. */
      mateSaves: async () => {
        const config = { adapter: pressMockAdapter }
        const { data } = await api.get<{ version: number }>(url, config)
        await api.put(url, { version: data.version, headline: 'Theirs' }, config)
      },
    }
  }

  async function loseThenLand(crossPost: boolean) {
    const lost = await lose('publish', crossPost)
    await lost.land()
  }

  const released = () => screen.queryByRole('heading', { name: 'Released to the wire' })
  const postLine = () => screen.getByTestId('post-outcome').textContent

  it('a lost publish, then an org-mate save: the retry opens the conflict, never "Released"', async () => {
    const lost = await lose('publish', false)
    await lost.mateSaves()
    await send('publish')
    await screen.findByTestId('conflict-prompt')
    expect(released()).toBeNull()
  })

  it('an org-mate who edited and published it is not reported as this request landing', async () => {
    const lost = await lose('publish', false)
    await lost.mateSaves()
    const config = { adapter: pressMockAdapter }
    const { data } = await api.get<{ version: number }>(lost.url, config)
    await api.post(`${lost.url}/publish`, { confirmed: true, version: data.version }, config)
    await send('publish')
    await screen.findByTestId('conflict-prompt')
    expect(screen.getByTestId('composer-live').textContent).not.toContain('Released to the wire')
    await userEvent.click(screen.getByRole('button', { name: 'Load their version' }))
    expect((headline() as HTMLTextAreaElement).value).toBe('Theirs')
  })

  it('a lost publish landed, then Schedule instead: the conflict shows it locked', async () => {
    const lost = await lose('publish', true)
    await lost.land()
    await chooseEmbargo()
    await send('schedule')
    await screen.findByTestId('conflict-prompt')
    expect(released()).toBeNull()
    expect(screen.queryByRole('button', { name: 'Keep mine' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Load their version' }))
    // Found to have gone after all: the post the lost request asked for is not confirmed.
    await waitFor(() => expect(postLine()).toBe('Social post: not confirmed. Check Social.'))
    expect(screen.getByTestId('composer-live').textContent)
      .toContain('Social post: not confirmed. Check Social.')
  })

  it('a lost schedule landed, then Schedule again: Embargoed, at the server\'s time', async () => {
    const lost = await lose('schedule', true)
    await lost.land()
    // The server's time is the one announced, even if it is not the one that was typed.
    const post = vi.mocked(api.post).getMockImplementation()
    vi.mocked(api.post).mockImplementation(async (url, body, config) => {
      try {
        return await (post as typeof api.post)(url, body, config)
      } catch (error) {
        const item = (error as { response?: { data?: { item?: object } } }).response?.data?.item
        if (item !== undefined) {
          Object.assign(item, { scheduledScenarioTime: '2027-12-02T15:30:00Z' })
        }
        throw error
      }
    })
    await send('schedule')
    await screen.findByRole('heading', { name: 'Embargoed' })
    expect(postLine())
      .toBe('Social post: not confirmed. If it was kept, it goes out when the embargo lifts.')
    expect(screen.getByTestId('composer-live').textContent)
      .toContain('Embargoed until Dec 2, 2027, 10:30 AM EST')
  })

  it('a retry asking for a post the landed request did not: says none was made', async () => {
    const lost = await lose('publish', false)
    await lost.land()
    await userEvent.click(panel().getByRole('checkbox'))
    await send('publish')
    await screen.findByRole('heading', { name: 'Released to the wire' })
    expect(postLine()).toBe('No social post was made.')
    expect(screen.getByTestId('composer-live').textContent).toContain('No social post was made.')
  })

  it('a retry that also loses its answer still reports the post the first one asked for', async () => {
    const lost = await lose('publish', true)
    await userEvent.click(panel().getByRole('checkbox'))
    const post = vi.mocked(api.post).getMockImplementation() as typeof api.post
    vi.mocked(api.post).mockImplementation(async (url, body, config) => {
      if (!url.endsWith('/publish')) return post(url, body, config)
      await lost.land()
      throw new AxiosError('Network Error')
    })
    await send('publish')
    await screen.findByRole('heading', { name: 'Released to the wire' })
    expect(postLine()).toBe('Social post: not confirmed. Check Social.')
  })

  it.each([
    ['paused', 503],
    ['rate limited', 429],
    ['refused', 403],
    ['failing with nothing changed', 500],
  ])('keeps the doubt, beside its own refusal, when a retry is %s', async (_name, status) => {
    await lose('publish', false)
    const post = vi.mocked(api.post).getMockImplementation() as typeof api.post
    vi.mocked(api.post).mockImplementation(async (url, body, config) => {
      if (url.endsWith('/publish')) throw axiosError(status)
      return post(url, body, config)
    })
    await send('publish')
    await waitFor(() => expect(problem()).toContain(
      'The earlier one may still have gone out; check the release before you try again.',
    ))
    expect(problem()).toContain('This try was not sent.')
    expect(problem()).not.toMatch(/nothing was sent/i)
    expect(screen.getByTestId('composer-live').textContent).not.toMatch(/nothing was sent/i)
    expect(problem()).toMatch(/may or may not have gone out/)
  })

  it('a lost publish found landed with other words opens the conflict, not success', async () => {
    const get = api.get.bind(api)
    const real = api.post.bind(api)
    mount()
    await typeHeadline()
    vi.spyOn(api, 'post').mockImplementation(async (url, body, config) => {
      const response = await real(url, body, config)
      if (url.endsWith('/publish')) throw new AxiosError('Network Error')
      return response
    })
    vi.spyOn(api, 'get').mockImplementation(async (url, config) => {
      const response = await get<object>(url, config)
      return { ...response, data: { ...response.data, headline: 'Theirs' } }
    })
    await send('publish')
    await screen.findByTestId('conflict-prompt')
    expect(released()).toBeNull()
  })

  it('a lost submit that lands late: the retry finds it held, at the same version', async () => {
    const real = api.post.bind(api)
    const sent: { url: string, body: unknown }[] = []
    vi.spyOn(api, 'post').mockImplementation(async (url, body, config) => {
      if (url.endsWith('/publish') && sent.length === 0) {
        sent.push({ url, body })
        throw new AxiosError('Network Error')
      }
      return real(url, body, config)
    })
    mount({ orgs: [MOCK_HARBOR_ORG] })
    await typeHeadline()
    const submit = async () => {
      await openConfirm('Submit for approval')
      await userEvent.click(within(dialog()).getByRole('button', { name: 'Submit for approval' }))
    }
    await submit()
    await screen.findByTestId('publish-problem')
    await real(sent[0]?.url ?? '', sent[0]?.body, { adapter: pressMockAdapter })
    await submit()
    await screen.findByRole('heading', { name: 'Pending approval' })
    expect(screen.getByTestId('composer-live').textContent).toContain('Submitted for approval')
    expect(screen.queryByTestId('publish-problem')).toBeNull()
  })

  it.each([
    ['other words', { headline: 'Theirs' }],
    ['the same words', {}],
  ])('a hold found a version on, after an org-mate saved %s, opens the conflict', async (
    _name, change,
  ) => {
    const real = api.post.bind(api)
    let calls = 0
    vi.spyOn(api, 'post').mockImplementation(async (url, body, config) => {
      if (url.endsWith('/publish') && ++calls === 1) throw new AxiosError('Network Error')
      return real(url, body, config)
    })
    mount({ orgs: [MOCK_HARBOR_ORG] })
    await typeHeadline()
    const submit = async () => {
      await openConfirm('Submit for approval')
      await userEvent.click(within(dialog()).getByRole('button', { name: 'Submit for approval' }))
    }
    await submit()
    await screen.findByTestId('publish-problem')
    // They save, then submit it themselves.
    const id = String(vi.mocked(api.post).mock.calls.find(c => c[0].endsWith('/publish'))?.[0])
      .split('/')[3] ?? ''
    const url = `/press/releases/${id}`
    const config = { adapter: pressMockAdapter }
    const { data } = await api.get<{ version: number }>(url, config)
    await api.put(url, { version: data.version, ...change }, config)
    await real(`${url}/publish`, { confirmed: true, version: data.version + 1 }, config)
    await submit()
    await screen.findByTestId('conflict-prompt')
    expect(screen.queryByRole('heading', { name: 'Pending approval' })).toBeNull()
  })

  it('a held release says nothing about a post, then or once it is published', async () => {
    const real = api.post.bind(api)
    vi.spyOn(api, 'post').mockImplementation(async (url, body, config) => {
      const response = await real(url, body, config)
      if (url.endsWith('/publish')) throw new AxiosError('Network Error')
      return response
    })
    let context: ComposerSlotContext | undefined
    mount({
      orgs: [{ ...MOCK_HARBOR_ORG, pairedHandle: '@HarborPointFR' }],
      publishPanel: next => {
        context = next
        return <PublishPanel context={next} previewDebounceMs={20} />
      },
    })
    await typeHeadline()
    await userEvent.click(panel().getByRole('checkbox'))
    await openConfirm('Submit for approval')
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Submit for approval' }))
    await screen.findByRole('heading', { name: 'Pending approval' })
    act(() => context?.adoptRelease({
      ...MOCK_PUBLISHED_RELEASE_AUTHOR,
      id: context?.release?.id ?? '',
      version: (context?.release?.version ?? 0) + 1,
    }))
    await screen.findByRole('heading', { name: 'Released to the wire' })
    expect(screen.queryByTestId('post-outcome')).toBeNull()
  })

  it('leaving the embargo through a conflict resets the timing and the time', async () => {
    const post = vi.spyOn(api, 'post')
    mount()
    await typeHeadline()
    await chooseEmbargo()
    await send('schedule')
    await screen.findByRole('heading', { name: 'Embargoed' })
    const url = (verbCalls(post)[0]?.url ?? '').replace(/\/schedule$/, '')
    await openConfirm('Cancel embargo')
    // An org-mate cancels it first.
    const config = { adapter: pressMockAdapter }
    const { data } = await api.get<{ version: number }>(url, config)
    await api.post(`${url}/unschedule`, { confirmed: true, version: data.version }, config)
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Cancel embargo' }))
    await screen.findByTestId('conflict-prompt')
    await userEvent.click(screen.getByRole('button', { name: 'Load their version' }))
    await screen.findByRole('button', { name: 'Publish to the wire' })
    expect(panel().getByRole<HTMLInputElement>('radio', { name: 'Release now' }).checked).toBe(true)
    expect(releaseLine()).toBe('For immediate release')
    await userEvent.click(panel().getByRole('radio', { name: /Embargo until/ }))
    expect(panel().getByLabelText<HTMLInputElement>(/Embargo lifts/).value).toBe('2026-12-02T11:20')
  })

  it('a retry that does go out replaces the doubt with the server\'s own answer', async () => {
    await lose('publish', true)
    await send('publish')
    await screen.findByRole('heading', { name: 'Released to the wire' })
    expect(postLine()).toBe('Social post: posted from @KestrelCountyEM.')
    expect(screen.queryByTestId('publish-problem')).toBeNull()
  })

  it('cancelling the confirm sheet keeps "may or may not"', async () => {
    await lose('publish', false)
    await openConfirm()
    await userEvent.click(within(dialog()).getByRole('button', { name: /Cancel|Keep/ }))
    expect(problem()).toMatch(/may or may not have gone out/)
  })

  /** A scheduled release whose "Cancel embargo" lands on the server but is never answered. */
  async function loseCancelEmbargo() {
    mount()
    await typeHeadline()
    await chooseEmbargo()
    await send('schedule')
    await screen.findByRole('heading', { name: 'Embargoed' })
    const real = api.post.bind(api)
    const sent: { url: string, body: unknown }[] = []
    vi.spyOn(api, 'post').mockImplementation(async (url, body, config) => {
      if (url.endsWith('/unschedule') && sent.length === 0) {
        sent.push({ url, body })
        throw new AxiosError('Network Error')
      }
      return real(url, body, config)
    })
    const cancel = async () => {
      await openConfirm('Cancel embargo')
      await userEvent.click(within(dialog()).getByRole('button', { name: 'Cancel embargo' }))
    }
    return {
      sent,
      cancel,
      land: () => real(sent[0]?.url ?? '', sent[0]?.body, { adapter: pressMockAdapter }),
    }
  }

  it('a lost Cancel embargo, then an org-mate edit: the retry never adopts theirs silently', async () => {
    const lost = await loseCancelEmbargo()
    await lost.cancel()
    await screen.findByTestId('publish-problem')
    await lost.land()
    const url = (lost.sent[0]?.url ?? '').replace(/\/unschedule$/, '')
    const config = { adapter: pressMockAdapter }
    const { data } = await api.get<{ version: number }>(url, config)
    await api.put(url, { version: data.version, headline: 'Theirs' }, config)
    const put = vi.spyOn(api, 'put')
    await lost.cancel()
    await screen.findByTestId('conflict-prompt')
    expect(screen.getByTestId('composer-live').textContent).not.toContain('Embargo cancelled')
    fireEvent.change(headline(), { target: { value: 'Typed after' } })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 60)) })
    expect(put).not.toHaveBeenCalled()
  })

  it('a cancelled draft that is not what is on the sheet opens the conflict, not success', async () => {
    const lost = await loseCancelEmbargo()
    const get = api.get.bind(api)
    vi.spyOn(api, 'get').mockImplementation(async (url, config) => {
      const response = await get<object>(url, config)
      return { ...response, data: { ...response.data, headline: 'Theirs' } }
    })
    // Deliver the request, then lose the answer.
    const post = vi.mocked(api.post).getMockImplementation() as typeof api.post
    vi.mocked(api.post).mockImplementation(async (url, body, config) => {
      await post(url, body, config)
      throw new AxiosError('Network Error')
    })
    lost.sent.push({ url: '', body: null })
    await lost.cancel()
    await screen.findByTestId('conflict-prompt')
    expect(screen.getByTestId('composer-live').textContent).not.toContain('Embargo cancelled')
  })

  it('a retry refused because the lost publish landed shows it released', async () => {
    await loseThenLand(true)
    await openConfirm()
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Publish now' }))
    await screen.findByRole('heading', { name: 'Released to the wire' })
    expect(screen.getByTestId('post-outcome').textContent)
      .toBe('Social post: not confirmed. Check Social.')
    expect(screen.queryByTestId('publish-problem')).toBeNull()
    expect(screen.queryByTestId('conflict-prompt')).toBeNull()
  })

  it('an edit after the lost publish landed: the save conflicts, and loading theirs clears the message', async () => {
    await loseThenLand(false)
    fireEvent.change(headline(), { target: { value: 'Edited after' } })
    await screen.findByTestId('conflict-prompt')
    expect(problem()).toMatch(/may or may not have gone out/)
    await userEvent.click(screen.getByRole('button', { name: 'Load their version' }))
    await waitFor(() => expect(screen.queryByTestId('publish-problem')).toBeNull())
    expect(screen.getByTestId('locked-note').textContent).toContain('published')
  })

  it('after Load their version, a later refusal compares what is on the sheet, not old typing', async () => {
    const id = MOCK_RETURNED_RELEASE_AUTHOR.id
    const url = `/press/releases/${id}`
    const config = { adapter: pressMockAdapter }
    const mateSaves = async (change: { headline?: string }) => {
      const { data } = await api.get<{ version: number }>(url, config)
      await api.put(url, { version: data.version, ...change }, config)
    }
    const publishIntoConflict = async () => {
      await openConfirm('Submit for approval')
      await userEvent.click(within(dialog()).getByRole('button', { name: 'Submit for approval' }))
      await screen.findByTestId('conflict-prompt')
    }
    mount({ orgs: [MOCK_HARBOR_ORG], initialRelease: MOCK_RETURNED_RELEASE_AUTHOR })
    await typeHeadline(' of mine')
    await waitFor(() => expect(screen.getByTestId('autosave-status').textContent).toMatch(/^Saved/))
    await mateSaves({ headline: 'Theirs' })
    await publishIntoConflict()
    await userEvent.click(screen.getByRole('button', { name: 'Load their version' }))
    // Their second save changes nothing on the sheet, so there is nothing to lose.
    await mateSaves({})
    await publishIntoConflict()
    const leave = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(leave)
    expect(leave.defaultPrevented).toBe(false)
  })

  it('Keep mine saves what was typed while the refused publish was in flight', async () => {
    const real = api.post.bind(api)
    let letGo: () => void = () => {}
    const held = new Promise<void>(resolve => { letGo = resolve })
    const post = vi.spyOn(api, 'post').mockImplementation(async (url, body, config) => {
      if (url.endsWith('/publish')) await held
      return real(url, body, config)
    })
    mount()
    await typeHeadline()
    await openConfirm()
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Publish now' }))
    await waitFor(() => expect(verbCalls(post)).toHaveLength(1))
    const id = verbCalls(post)[0]?.url.split('/')[3] ?? ''
    const url = `/press/releases/${id}`
    const { data: before } = await api.get<{ version: number }>(url, { adapter: pressMockAdapter })
    await api.put(url, { version: before.version, headline: 'Theirs' }, { adapter: pressMockAdapter })
    fireEvent.change(headline(), { target: { value: 'Typed meanwhile' } })
    letGo()
    await screen.findByTestId('conflict-prompt')
    await userEvent.click(screen.getByRole('button', { name: 'Keep mine' }))
    await waitFor(() => expect(screen.getByTestId('autosave-status').textContent).toMatch(/^Saved at/))
    const { data } = await api.get<{ headline: string }>(url, { adapter: pressMockAdapter })
    expect(data.headline).toBe('Typed meanwhile')
  })

  it('a schedule found landed: does not send the PIO to post by hand', async () => {
    const real = api.post.bind(api)
    vi.spyOn(api, 'post').mockImplementation(async (url, body, config) => {
      const response = await real(url, body, config)
      if (url.endsWith('/schedule')) throw new AxiosError('Network Error')
      return response
    })
    mount()
    await typeHeadline()
    await userEvent.click(panel().getByRole('checkbox'))
    await userEvent.click(panel().getByRole('radio', { name: /Embargo until/ }))
    fireEvent.change(panel().getByLabelText(/Embargo lifts/), {
      target: { value: '2027-12-02T10:00' },
    })
    await openConfirm('Schedule release')
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Schedule release' }))
    const text = 'Social post: not confirmed. If it was kept, it goes out when the embargo lifts.'
    await waitFor(() => expect(screen.getByTestId('post-outcome').textContent).toBe(text))
    expect(screen.getByTestId('composer-live').textContent).toContain(text)
    expect(screen.getByTestId('publish-panel').textContent).not.toContain('Check Social')
  })

  it('checks for an upload that started while the sheet was saving', async () => {
    const real = api.put.bind(api)
    let letGo: () => void = () => {}
    const held = new Promise<void>(resolve => { letGo = resolve })
    const post = api.post.bind(api)
    vi.spyOn(api, 'post').mockImplementation(async (url, body, config) => {
      if (url === '/press/documents') await new Promise<void>(() => {})
      return post(url, body, config)
    })
    mount()
    await typeHeadline()
    await waitFor(() => expect(screen.getByTestId('autosave-status').textContent).toMatch(/^Saved/))
    vi.spyOn(api, 'put').mockImplementation(async (url, body, config) => {
      await held
      return real(url, body, config)
    })
    fireEvent.change(headline(), { target: { value: 'One more edit' } })
    await userEvent.click(panel().getByRole('button', { name: 'Publish to the wire' }))
    await userEvent.upload(
      screen.getByTestId('pdf-input'),
      new File(['%PDF-1.7'], 'slow.pdf', { type: 'application/pdf' }),
    )
    letGo()
    await screen.findByTestId('publish-problem')
    expect(problem()).toBe('An attachment is still uploading. Wait for it to finish.')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('no answer but the gate holds it: shows Pending approval, not "nothing was sent"', async () => {
    const real = api.post.bind(api)
    vi.spyOn(api, 'post').mockImplementation(async (url, body, config) => {
      const response = await real(url, body, config)
      if (url.endsWith('/publish')) throw axiosError(500)
      return response
    })
    mount({ orgs: [MOCK_HARBOR_ORG] })
    await typeHeadline()
    await openConfirm('Submit for approval')
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Submit for approval' }))
    await screen.findByRole('heading', { name: 'Pending approval' })
  })

  it('400s the author can act on are said in the wire\'s words', async () => {
    await publishAndFail(axiosError(400, { detail: MOCK_CROSS_POST_TOO_LONG }))
    expect(problem()).toContain('The social post is too long.')
    expect(problem()).not.toContain('cross-post')
  })

  it('400 for an embargo the server calls past', async () => {
    failVerb('schedule', axiosError(400, { detail: MOCK_EMBARGO_PAST }))
    mount()
    await typeHeadline()
    await userEvent.click(panel().getByRole('radio', { name: /Embargo until/ }))
    await openConfirm('Schedule release')
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Schedule release' }))
    await screen.findByTestId('publish-problem')
    expect(problem()).toBe('That time has passed. Choose a time later than now. Nothing was sent.')
  })

  it('a version change between opening the sheet and confirming sends no verb', async () => {
    const post = vi.spyOn(api, 'post')
    mount()
    await typeHeadline()
    await openConfirm()
    // Something lands on the sheet while it is open; the confirm's own flush saves it.
    fireEvent.change(headline(), { target: { value: 'Changed underneath' } })
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Publish now' }))
    await screen.findByTestId('publish-problem')
    expect(problem()).toBe(
      'This release changed since you reviewed it. Nothing was sent. Check it, then try again.',
    )
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(verbCalls(post)).toEqual([])
  })

  it('the reload state blocks release and sends nothing', async () => {
    const identity = vi.spyOn(tokenStore, 'isPageIdentityCurrent').mockReturnValue(false)
    const post = vi.spyOn(api, 'post')
    const put = vi.spyOn(api, 'put')
    mount({ orgs: [MOCK_HARBOR_ORG], initialRelease: MOCK_RETURNED_RELEASE_AUTHOR })
    fireEvent.change(headline(), { target: { value: 'Edited under another identity' } })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Reload page' })).toBeTruthy())
    // The page's own identity check passes again: the reload state alone must still block.
    identity.mockReturnValue(true)
    const button = panel().getByRole('button', { name: 'Submit for approval' })
    expect(button.getAttribute('aria-disabled')).toBe('true')
    expect(panel().getByText(/latest changes are not saved/)).toBeTruthy()
    await userEvent.click(button)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(post).not.toHaveBeenCalled()
    expect(put).not.toHaveBeenCalled()
  })

  it('a double click or repeated Enter on Publish now sends exactly one verb', async () => {
    const real = api.post.bind(api)
    let release: () => void = () => {}
    const held = new Promise<void>(resolve => { release = resolve })
    const post = vi.spyOn(api, 'post').mockImplementation(async (url, body, config) => {
      if (url.endsWith('/publish')) await held
      return real(url, body, config)
    })
    mount()
    await typeHeadline()
    await openConfirm()
    const confirmButton = within(dialog()).getByRole('button', { name: 'Publish now' })
    await userEvent.dblClick(confirmButton)
    confirmButton.focus()
    await userEvent.keyboard('{Enter}{Enter}{Enter}')
    await userEvent.keyboard('{Escape}')
    expect(dialog()).toBeTruthy()
    release()
    await screen.findByRole('heading', { name: 'Released to the wire' })
    expect(verbCalls(post)).toHaveLength(1)
  })

  it('429 from the mock\'s limiter, with its Retry-After', async () => {
    mount()
    await typeHeadline()
    setPublishMockRateLimit('publish', 1, 3)
    await openConfirm()
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Publish now' }))
    await screen.findByTestId('publish-problem')
    expect(problem()).toContain('Wait 3 seconds')
  })

  it('429: says how long to wait, holds the button, never re-sends by itself', async () => {
    const error = axiosError(429)
    if (error.response) error.response.headers = { 'retry-after': '1' }
    const post = await publishAndFail(error)
    expect(problem()).toContain('Wait 1 second, then try again.')
    const button = panel().getByRole('button', { name: 'Publish to the wire' })
    expect(button.getAttribute('aria-disabled')).toBe('true')
    await waitFor(() => expect(button.getAttribute('aria-disabled')).toBe('false'), { timeout: 3000 })
    expect(verbCalls(post)).toHaveLength(1)
  })

  it.each([
    ['no response', new AxiosError('Network Error')],
    ['a timeout', axiosError(408)],
    ['a 502', axiosError(502)],
    ['a 504', axiosError(504)],
  ])('%s with the release unchanged: never claims nothing was sent', async (_name, error) => {
    await publishAndFail(error)
    expect(problem()).toMatch(/may or may not have gone out/)
    expect(problem()).not.toMatch(/Nothing was sent/)
  })

  it('a 500 that changed nothing says nothing was sent', async () => {
    await publishAndFail(axiosError(500))
    expect(problem()).toBe('The wire did not answer. Nothing was sent. Try again.')
  })

  it('no answer but it did land: reads the release back and shows it released', async () => {
    const real = api.post.bind(api)
    vi.spyOn(api, 'post').mockImplementation(async (url, body, config) => {
      const response = await real(url, body, config)
      if (url.endsWith('/publish')) throw axiosError(500)
      return response
    })
    mount()
    await typeHeadline()
    await openConfirm()
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Publish now' }))
    await screen.findByRole('heading', { name: 'Released to the wire' })
  })

  it('landed without an answer: a requested social post reads as not confirmed', async () => {
    const real = api.post.bind(api)
    vi.spyOn(api, 'post').mockImplementation(async (url, body, config) => {
      const response = await real(url, body, config)
      if (url.endsWith('/publish')) throw new AxiosError('Network Error')
      return response
    })
    mount()
    await typeHeadline()
    await userEvent.click(panel().getByRole('checkbox'))
    await openConfirm()
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Publish now' }))
    await screen.findByRole('heading', { name: 'Released to the wire' })
    expect(screen.getByTestId('post-outcome').textContent)
      .toBe('Social post: not confirmed. Check Social.')
    expect(screen.getByTestId('composer-live').textContent)
      .toContain('Social post: not confirmed. Check Social.')
  })

  it('no answer and unreadable: says it may have gone out', async () => {
    const get = vi.spyOn(api, 'get')
    failVerb('publish', axiosError(500))
    mount()
    await typeHeadline()
    await openConfirm()
    get.mockRejectedValue(axiosError(500))
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Publish now' }))
    await screen.findByTestId('publish-problem')
    expect(problem()).toMatch(/may or may not have gone out/)
  })
})

describe('accessibility (NFR-001)', () => {
  it('has no serious violations in the panel, with the card, or in the confirm sheet', async () => {
    const { container } = mount()
    await typeHeadline()
    await userEvent.click(panel().getByRole('radio', { name: /Embargo until/ }))
    await userEvent.click(panel().getByRole('checkbox'))
    await screen.findByTestId('crosspost-card')
    expect(await seriousAxeViolations(container)).toEqual([])
    await openConfirm('Schedule release')
    expect(await seriousAxeViolations(dialog())).toEqual([])
  })

  it('has none in the scheduled state', async () => {
    const { container } = mount({ initialRelease: MOCK_EMBARGOED_RELEASE_AUTHOR })
    expect(await seriousAxeViolations(container)).toEqual([])
  })

})
