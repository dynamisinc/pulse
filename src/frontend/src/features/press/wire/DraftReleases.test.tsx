/**
 * Press fault F3: "Your drafts" on the wire. A PIO finds and reopens their org's never-submitted
 * drafts; nobody else sees the section or sends the request. Scenario time only (COR-053),
 * loading / failure / empty said in words, a failure spoken in the page's ONE polite region,
 * a refusal hides the section without retrying, no release shown twice, axe clean.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { AxiosRequestConfig } from 'axios'
import { api } from '@/core/services/api'
import { axiosError } from '@/features/channels/data/dataTestUtils'
import { seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import type { ReleaseAuthorDto } from '../contract'
import {
  MOCK_KESTREL_ORG,
  MOCK_PENDING_RELEASE_AUTHOR,
  MOCK_RETURNED_RELEASE_AUTHOR,
  setPressMockScenario,
} from '../mocks'
import { installReadHarness, mountPress } from '../testing/readHarness'
import { DRAFTS_SHOWN } from './DraftReleases'
import { DRAFTS_FAILED_SAID, newestSavedFirst } from './useDraftReleases'

vi.mock('@/core/exerciseContext', () => {
  const scope = { exerciseId: 'ex-1', timeZone: 'America/Chicago' }
  return { useExerciseContext: () => scope, useOptionalExerciseContext: () => scope }
})
const session = vi.hoisted(() => ({ isReadOnly: false }))
vi.mock('@/core/auth/session', async importOriginal => ({
  ...await importOriginal<typeof import('@/core/auth/session')>(),
  useOptionalSession: () => ({ accountId: 'acct-1', isReadOnly: session.isReadOnly }),
  useSession: () => ({ accountId: 'acct-1', isReadOnly: session.isReadOnly }),
}))

installReadHarness()

beforeEach(() => {
  session.isReadOnly = false
})

const REGIONS = '[aria-live], [role="status"], [role="alert"]'
const regions = () => Array.from(document.querySelector('[data-press-channel]')
  ?.querySelectorAll<HTMLElement>(REGIONS) ?? [])
const spoken = () => regions().map(region => region.textContent ?? '').join('|')

function draft(over: Partial<ReleaseAuthorDto>): ReleaseAuthorDto {
  return {
    ...MOCK_RETURNED_RELEASE_AUTHOR,
    id: 'draft-1',
    orgPersonaId: MOCK_KESTREL_ORG.personaId,
    payload: { ...MOCK_RETURNED_RELEASE_AUTHOR.payload, orgPersonaId: MOCK_KESTREL_ORG.personaId },
    state: 'draft',
    headline: 'Cooling centers extend hours',
    returnNote: null,
    updatedScenarioTime: null,
    savedScenarioTime: '2026-12-02T15:05:00-06:00',
    permalink: null,
    ...over,
  }
}

const SHELTER = draft({})
const UNTITLED = draft({ id: 'draft-2', headline: '', savedScenarioTime: '2026-12-01T09:40:00-06:00' })

const isDraftRead = (url: string, config?: AxiosRequestConfig) =>
  url === '/press/releases' && (config?.params as { state?: string } | undefined)?.state === 'draft'

const ok = (data: unknown) =>
  Promise.resolve({ data, status: 200, statusText: 'OK', headers: {}, config: {} })

/** Answers the drafts read with `answer`; every other read goes to the real mocks. */
function stubDrafts(answer: () => Promise<unknown>) {
  const real = api.get.bind(api)
  return vi.spyOn(api, 'get').mockImplementation((url, config) =>
    isDraftRead(url, config) ? answer() as never : real(url, config))
}

const draftReads = (get: ReturnType<typeof stubDrafts>) =>
  get.mock.calls.filter(([url, config]) => isDraftRead(url, config)).length

describe('your drafts on the wire', () => {
  it('lists the drafts with their scenario-time saved stamp and a way back into the composer', async () => {
    const get = stubDrafts(() => ok([SHELTER, UNTITLED]))
    mountPress('/press')
    const section = await screen.findByRole('region', { name: 'Your drafts' })
    const rows = await within(section).findAllByTestId('draft-row')
    expect(rows).toHaveLength(2)
    const [first, second] = rows as [HTMLElement, HTMLElement]

    expect(within(first).getByRole('link', { name: SHELTER.headline }).getAttribute('href'))
      .toBe(`/press/compose/${SHELTER.id}`)
    expect(within(first).getByText(MOCK_KESTREL_ORG.name)).toBeTruthy()
    // 15:05 in the exercise zone (COR-053); the harness pins the wall clock to 2031.
    const stamp = within(first).getByTestId('scenario-dateline')
    expect(first.textContent).toMatch(/Saved/)
    expect(stamp.textContent).toMatch(/3:05/)
    expect(stamp.querySelector('time')?.getAttribute('dateTime')).toBe(SHELTER.savedScenarioTime)
    expect(first.textContent).not.toMatch(/2031/)

    expect(within(second).getByRole('link', { name: 'Untitled draft' }).getAttribute('href'))
      .toBe(`/press/compose/${UNTITLED.id}`)
    expect(within(second).getByTestId('scenario-dateline').textContent).toMatch(/9:40/)
    expect(draftReads(get)).toBeGreaterThan(0)
  })

  it('falls back to no stamp when a server that predates savedScenarioTime sends none', async () => {
    const { savedScenarioTime, ...older } = SHELTER
    void savedScenarioTime
    stubDrafts(() => ok([older]))
    mountPress('/press')
    const row = await screen.findByTestId('draft-row')
    expect(within(row).getByRole('link', { name: SHELTER.headline })).toBeTruthy()
    expect(within(row).queryByTestId('scenario-dateline')).toBeNull()
  })

  it('shows nothing to a participant who may release as no org, and never asks', async () => {
    setPressMockScenario('noOrgs')
    const get = stubDrafts(() => ok([SHELTER]))
    mountPress('/press')
    await screen.findAllByTestId('release-row')
    await waitFor(() => expect(get.mock.calls.some(([url]) => url === '/press/orgs')).toBe(true))
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(screen.queryByTestId('press-drafts')).toBeNull()
    expect(screen.queryByText(SHELTER.headline)).toBeNull()
    expect(draftReads(get)).toBe(0)
  })

  it('shows nothing, and never asks, once the exercise has ended (as for New release)', async () => {
    const get = stubDrafts(() => ok([SHELTER]))
    mountPress('/press', { ended: true })
    await screen.findAllByTestId('release-row')
    await waitFor(() => expect(get.mock.calls.some(([url]) => url === '/press/orgs')).toBe(true))
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(screen.queryByRole('link', { name: 'New release' })).toBeNull()
    expect(screen.queryByTestId('press-drafts')).toBeNull()
    expect(draftReads(get)).toBe(0)
  })

  it('shows nothing, and never asks, in a shared read-only session (as for New release)', async () => {
    session.isReadOnly = true
    const get = stubDrafts(() => ok([SHELTER]))
    mountPress('/press')
    await screen.findAllByTestId('release-row')
    await waitFor(() => expect(get.mock.calls.some(([url]) => url === '/press/orgs')).toBe(true))
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(screen.queryByRole('link', { name: 'New release' })).toBeNull()
    expect(screen.queryByTestId('press-drafts')).toBeNull()
    expect(draftReads(get)).toBe(0)
  })

  it.each([403, 404])('hides the section on a %i refusal, without retrying it', async status => {
    const get = stubDrafts(() => Promise.reject(axiosError(status)))
    mountPress('/press')
    await screen.findAllByTestId('release-row')
    await waitFor(() => expect(draftReads(get)).toBe(1))
    await waitFor(() => expect(screen.queryByTestId('press-drafts')).toBeNull())
    // Past the first retry delay (1 s): a refusal is never asked again, and says nothing.
    await new Promise(resolve => setTimeout(resolve, 1500))
    expect(draftReads(get)).toBe(1)
    expect(screen.queryByTestId('press-drafts-error')).toBeNull()
    expect(spoken()).not.toContain(DRAFTS_FAILED_SAID)
  }, 10_000)

  it('never shows another org\'s draft, even if the server over-returns it', async () => {
    setPressMockScenario('harborOnly')
    stubDrafts(() => ok([SHELTER]))
    mountPress('/press')
    expect(await screen.findByTestId('press-drafts-empty')).toBeTruthy()
    expect(screen.queryByText(SHELTER.headline)).toBeNull()
  })

  it('says it is loading while the list is on its way', async () => {
    stubDrafts(() => new Promise(() => {}))
    mountPress('/press')
    const section = await screen.findByRole('region', { name: 'Your drafts' })
    expect(within(section).getByText('Finding your drafts')).toBeTruthy()
    expect(section.getAttribute('aria-busy')).toBe('true')
  })

  it('says when there are no drafts', async () => {
    stubDrafts(() => ok([]))
    mountPress('/press')
    const empty = await screen.findByTestId('press-drafts-empty')
    expect(empty.textContent).toContain('No drafts')
    expect(screen.queryByTestId('draft-row')).toBeNull()
  })

  it('says when the list failed, and loads it on Try again', async () => {
    let fail = true
    stubDrafts(() => (fail ? Promise.reject(axiosError(500)) : ok([SHELTER])))
    mountPress('/press')
    const error = await screen.findByTestId('press-drafts-error', {}, { timeout: 8000 })
    expect(error.textContent).toContain('Your drafts did not load.')
    expect(error.textContent).not.toMatch(/500/)
    fail = false
    await userEvent.click(within(error).getByRole('button', { name: /Try again/ }))
    // The button is gone while the list is read again: focus is on the section heading, not lost.
    const heading = screen.getByRole('heading', { level: 2, name: 'Your drafts' })
    expect(document.activeElement).toBe(heading)
    expect(await screen.findByRole('link', { name: SHELTER.headline })).toBeTruthy()
    expect(document.activeElement).toBe(heading)
  }, 15_000)

  it('speaks a failure in the page\'s one polite region, and takes it back once loaded', async () => {
    let fail = true
    stubDrafts(() => (fail ? Promise.reject(axiosError(500)) : ok([SHELTER])))
    mountPress('/press')
    const error = await screen.findByTestId('press-drafts-error', {}, { timeout: 8000 })
    await waitFor(() => expect(spoken()).toContain(DRAFTS_FAILED_SAID))
    expect(regions()).toHaveLength(1)
    expect(error.closest(REGIONS)).toBeNull()
    fail = false
    await userEvent.click(within(error).getByRole('button', { name: /Try again/ }))
    await screen.findByRole('link', { name: SHELTER.headline })
    await waitFor(() => expect(spoken()).not.toContain(DRAFTS_FAILED_SAID))
    expect(regions()).toHaveLength(1)
  }, 15_000)

  it('never repeats a returned or pending release as a draft', async () => {
    // A stale or over-broad answer: the returned release (already listed as returned) as a draft,
    // a pending one, and a real draft.
    const staleReturned = { ...MOCK_RETURNED_RELEASE_AUTHOR, state: 'draft' as const, returnNote: null }
    stubDrafts(() => ok([staleReturned, MOCK_PENDING_RELEASE_AUTHOR, SHELTER]))
    mountPress('/press')
    await screen.findByTestId('returned-row')
    const rows = await screen.findAllByTestId('draft-row')
    expect(rows).toHaveLength(1)
    expect(within(rows[0] as HTMLElement).getByText(SHELTER.headline)).toBeTruthy()
    expect(screen.getAllByText(MOCK_RETURNED_RELEASE_AUTHOR.headline)).toHaveLength(1)
    expect(screen.queryByText(MOCK_PENDING_RELEASE_AUTHOR.headline)).toBeNull()
  })

  it('follows the organization filter', async () => {
    stubDrafts(() => ok([SHELTER]))
    mountPress('/press')
    await screen.findByTestId('draft-row')
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: 'Organization' }),
      'harbor-point-fire-rescue',
    )
    expect(await screen.findByTestId('press-drafts-empty')).toBeTruthy()
    expect(screen.queryByText(SHELTER.headline)).toBeNull()
  })

  it('lists the newest save first, whatever order the server sent', async () => {
    const NEWEST = draft({ id: 'draft-3', headline: 'Road closures', savedScenarioTime: '2026-12-02T16:30:00-06:00' })
    const UNDATED = draft({ id: 'draft-4', headline: 'No time at all', savedScenarioTime: null })
    stubDrafts(() => ok([UNTITLED, UNDATED, SHELTER, NEWEST]))
    mountPress('/press')
    const rows = await screen.findAllByTestId('draft-row')
    expect(rows.map(row => within(row).getByRole('link').textContent))
      .toEqual(['Road closures', SHELTER.headline, 'Untitled draft', 'No time at all'])
  })

  it('orders by the saved time, falling back to the update time, missing last', () => {
    const a = draft({ id: 'a', savedScenarioTime: null, updatedScenarioTime: '2026-12-02T12:00:00Z' })
    const b = draft({ id: 'b', savedScenarioTime: '2026-12-02T13:00:00Z' })
    const c = draft({ id: 'c', savedScenarioTime: null, updatedScenarioTime: null })
    const d = draft({ id: 'd', savedScenarioTime: null, updatedScenarioTime: null })
    expect(newestSavedFirst([c, a, d, b]).map(r => r.id)).toEqual(['b', 'a', 'c', 'd'])
  })

  it(`shows the newest ${DRAFTS_SHOWN}, with a disclosure button for the rest`, async () => {
    const many = Array.from({ length: 7 }, (_, i) => draft({
      id: `many-${i}`,
      headline: `Draft number ${i}`,
      savedScenarioTime: `2026-12-02T1${i}:00:00-06:00`,
    }))
    stubDrafts(() => ok(many))
    mountPress('/press')
    expect(await screen.findAllByTestId('draft-row')).toHaveLength(DRAFTS_SHOWN)
    expect(screen.getByRole('link', { name: 'Draft number 6' })).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Draft number 0' })).toBeNull()
    const toggle = screen.getByRole('button', { name: 'Show all drafts (7)' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    const list = document.getElementById(toggle.getAttribute('aria-controls') ?? '')
    expect(list?.tagName).toBe('UL')

    // Keyboard: reach it and press Enter.
    toggle.focus()
    await userEvent.keyboard('{Enter}')
    expect(screen.getAllByTestId('draft-row')).toHaveLength(7)
    const fewer = screen.getByRole('button', { name: 'Show fewer drafts' })
    expect(fewer).toBe(toggle)
    expect(fewer.getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(fewer)

    await userEvent.click(fewer)
    expect(screen.getAllByTestId('draft-row')).toHaveLength(DRAFTS_SHOWN)
    expect(document.activeElement).toBe(toggle)
  })

  it(`has no disclosure button for ${DRAFTS_SHOWN} drafts or fewer`, async () => {
    const few = Array.from({ length: DRAFTS_SHOWN }, (_, i) => draft({ id: `few-${i}`, headline: `Few ${i}` }))
    stubDrafts(() => ok(few))
    mountPress('/press')
    expect(await screen.findAllByTestId('draft-row')).toHaveLength(DRAFTS_SHOWN)
    expect(screen.queryByRole('button', { name: /drafts/ })).toBeNull()
  })

  it('never shows the cached rows on a return to the wire whose read failed', async () => {
    let fail = false
    stubDrafts(() => (fail ? Promise.reject(axiosError(500)) : ok([SHELTER])))
    mountPress('/press', { goTo: '/press' })
    await screen.findByRole('link', { name: SHELTER.headline })
    await userEvent.click(screen.getByRole('button', { name: 'go compose' }))
    await waitFor(() => expect(screen.queryByTestId('press-drafts')).toBeNull())
    fail = true
    await userEvent.click(screen.getByRole('button', { name: 'go to' }))
    // The cache still holds the draft, but this mount's read failed: no stale rows, the error.
    expect(await screen.findByTestId('press-drafts-error', {}, { timeout: 8000 })).toBeTruthy()
    expect(screen.queryByRole('link', { name: SHELTER.headline })).toBeNull()
  }, 15_000)

  it('keeps confirmed rows through a failed background read, as the wire list does', async () => {
    let fail = false
    stubDrafts(() => (fail ? Promise.reject(axiosError(500)) : ok([SHELTER])))
    const { client } = mountPress('/press')
    await screen.findByRole('link', { name: SHELTER.headline })
    fail = true
    await act(async () => {
      await client.refetchQueries({ queryKey: ['press', 'ex-1', 'drafts'] })
    })
    expect(screen.getByRole('link', { name: SHELTER.headline })).toBeTruthy()
    expect(screen.queryByTestId('press-drafts-error')).toBeNull()
  }, 10_000)

  it('reads afresh when someone becomes an author after mount, even over a fresh cache', async () => {
    // The app's default staleTime (60 s) would call a cached list fresh; the orgs arrive late.
    const STALE = draft({ id: 'draft-stale', headline: 'Cached before they were an author' })
    const real = api.get.bind(api)
    let letOrgs = () => {}
    let letDrafts = () => {}
    const orgsHeld = new Promise<void>(resolve => { letOrgs = resolve })
    const draftsHeld = new Promise<void>(resolve => { letDrafts = resolve })
    const get = vi.spyOn(api, 'get').mockImplementation((url, config) => {
      if (url === '/press/orgs') return orgsHeld.then(() => real(url, config))
      if (isDraftRead(url, config)) return draftsHeld.then(() => ok([SHELTER])) as never
      return real(url, config)
    })
    const { client } = mountPress('/press')
    client.setDefaultOptions({ queries: { retry: false, staleTime: 60_000 } })
    act(() => {
      client.setQueryData(['press', 'ex-1', 'drafts'], [STALE])
    })
    await screen.findAllByTestId('release-row')
    expect(screen.queryByTestId('press-drafts')).toBeNull()

    letOrgs()
    const section = await screen.findByRole('region', { name: 'Your drafts' })
    await waitFor(() => expect(draftReads(get)).toBe(1))
    // The rows cached before they were an author are not shown while the fresh read runs.
    expect(within(section).getByText('Finding your drafts')).toBeTruthy()
    expect(screen.queryByText(STALE.headline)).toBeNull()

    letDrafts()
    expect(await screen.findByRole('link', { name: SHELTER.headline })).toBeTruthy()
    expect(screen.queryByText(STALE.headline)).toBeNull()
  })

  it('is axe clean with drafts listed', async () => {
    stubDrafts(() => ok([SHELTER, UNTITLED]))
    const { container } = mountPress('/press')
    await screen.findAllByTestId('draft-row')
    await screen.findAllByTestId('release-row')
    expect(await seriousAxeViolations(container)).toEqual([])
  })
})
