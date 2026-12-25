/**
 * Story 09: the wire and newsrooms. AC "The wire" (PRS-010), "Org newsroom" (PRS-012),
 * "Author-visible embargo" (wire row), live add / retract, staged empty, isolation, a11y.
 */
import { describe, expect, it, vi } from 'vitest'
import { act, screen, waitFor, within, renderHook } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HubConnectionState } from '@/core/realtime/connection'
import { api } from '@/core/services/api'
import { axiosError } from '@/features/channels/data/dataTestUtils'
import { seriousAxeViolations, pinScenarioClock } from '@/features/channels/primitives/primitivesTestUtils'
import {
  MOCK_EMBARGOED_RELEASE_AUTHOR,
  MOCK_KESTREL_ORG,
  MOCK_PUBLISHED_RELEASE_CONTENT,
  MOCK_RETURNED_RELEASE_AUTHOR,
  setApprovalMockViewer,
  setPressMockScenario,
} from '../mocks'
import { MOCK_PRESS_PAGE_SIZE, registerMockPublicReleases } from '../mocks/pressPublicMock'
import { MOCK_HARBOR_RELEASE_CONTENT, MOCK_PRESS_OUTLETS } from '../mocks/publicFixtures'
import { useListArrivals } from './useHeldArrivals'
import { newsroomsOf } from '../shared/outlets'
import { installReadHarness, mountPress, setScroll, summaryFrame } from '../testing/readHarness'

vi.mock('@/core/exerciseContext', () => {
  const scope = { exerciseId: 'ex-1', timeZone: 'America/Chicago' }
  return { useExerciseContext: () => scope, useOptionalExerciseContext: () => scope }
})
vi.mock('@/core/auth/session', async importOriginal => ({
  ...await importOriginal<typeof import('@/core/auth/session')>(),
  useOptionalSession: () => ({ accountId: 'acct-1', isReadOnly: false }),
  useSession: () => ({ accountId: 'acct-1', isReadOnly: false }),
}))

installReadHarness()

const EMBARGO = MOCK_EMBARGOED_RELEASE_AUTHOR

async function rows() {
  return await screen.findAllByTestId('release-row')
}

function at(all: readonly HTMLElement[], index: number): HTMLElement {
  const found = all[index]
  if (found === undefined) throw new Error(`no row ${index}`)
  return found
}

const newRelease = () => summaryFrame(MOCK_PUBLISHED_RELEASE_CONTENT, {
  id: 'live-1',
  slug: 'live-one',
  permalink: '/press/kestrel-county-em/live-one',
  headline: 'Curfew lifts downtown',
  publishedScenarioTime: '2026-12-02T15:00:00-06:00',
})

describe('the wire', () => {
  it('lists releases newest first with letterhead, source, dek and scenario dateline', async () => {
    mountPress('/press')
    const all = await rows()
    const [first, second] = [at(all, 0), at(all, 1)]
    expect(screen.getByRole('heading', { level: 1, name: 'The Wire Room' })).toBeTruthy()
    expect(screen.getByRole('main')).toBeTruthy()
    expect(within(first).getByRole('link', { name: MOCK_PUBLISHED_RELEASE_CONTENT.headline })
      .getAttribute('href'))
      .toBe(MOCK_PUBLISHED_RELEASE_CONTENT.permalink)
    expect(within(first).getByText('Kestrel County EM')).toBeTruthy()
    expect(within(first).getByText(MOCK_PUBLISHED_RELEASE_CONTENT.dek ?? '')).toBeTruthy()
    // 14:25 in the exercise zone (COR-053); the wall clock is pinned to 2031.
    expect(within(first).getByTestId('scenario-dateline').textContent).toMatch(/2:25/)
    expect(first.textContent).not.toMatch(/2031/)
    expect(within(second).getByText(MOCK_HARBOR_RELEASE_CONTENT.headline)).toBeTruthy()
    // A silent rewrite moves only `updatedScenarioTime`: no marker on the wire.
    expect(screen.queryByTestId('scenario-dateline-updated')).toBeNull()
  })

  it('filters by newsroom from a labelled select and keeps it in the address', async () => {
    mountPress('/press')
    await rows()
    const filter = screen.getByRole('combobox', { name: 'Organization' })
    await userEvent.selectOptions(filter, 'harbor-point-fire-rescue')
    await waitFor(async () => expect(await rows()).toHaveLength(1))
    expect(at(await rows(), 0).textContent).toContain('Dock Road reopens')
    expect(screen.getByTestId('where').textContent).toBe('/press?org=harbor-point-fire-rescue')
  })

  it('reads with no exercise id in any request (XC-001)', async () => {
    const get = vi.spyOn(api, 'get')
    mountPress('/press')
    await rows()
    expect(JSON.stringify(get.mock.calls.map(c => [c[0], c[1]?.params]))).not.toContain('ex-1')
  })

  it('shows a staged empty state', async () => {
    const { push } = mountPress('/press')
    for (const row of [MOCK_PUBLISHED_RELEASE_CONTENT, MOCK_HARBOR_RELEASE_CONTENT]) {
      await rows()
      push('ContentRetracted', {
        id: row.id, channelId: 'press', permalink: row.permalink,
        retractedScenarioTime: '2026-12-02T16:00:00-06:00',
      })
    }
    expect((await screen.findByTestId('press-empty')).textContent).toContain('No releases yet')
  })

  it('adds a live release at the top and announces it politely', async () => {
    const { push } = mountPress('/press')
    await rows()
    push('ContentPublished', newRelease())
    await waitFor(async () => expect(await rows()).toHaveLength(3))
    expect(at(await rows(), 0).textContent).toContain('Curfew lifts')
    const live = screen.getByTestId('live-region-announcer')
    expect(live.getAttribute('aria-live')).toBe('polite')
    await waitFor(() => expect(live.textContent).toContain('1 new release'))
  })

  it('holds a live release while the reader has scrolled, then shows it on request', async () => {
    const { push } = mountPress('/press')
    await rows()
    setScroll(600)
    push('ContentPublished', newRelease())
    const pill = await screen.findByRole('button', { name: 'Show 1 new release' })
    expect(await rows()).toHaveLength(2)
    await userEvent.click(pill)
    expect(await rows()).toHaveLength(3)
  })

  it('removes a retracted row live', async () => {
    const { push } = mountPress('/press')
    await rows()
    push('ContentRetracted', {
      id: MOCK_PUBLISHED_RELEASE_CONTENT.id, channelId: 'press',
      permalink: MOCK_PUBLISHED_RELEASE_CONTENT.permalink,
      retractedScenarioTime: '2026-12-02T16:00:00-06:00',
    })
    await waitFor(async () => expect(await rows()).toHaveLength(1))
  })

  it('shows an org member their embargoed release with the SCHEDULED chip and sheet link', async () => {
    pinScenarioClock('2026-12-03T11:41:00Z')
    mountPress('/press')
    const row = await screen.findByTestId('scheduled-row')
    expect(within(row).getByTestId('scheduled-chip').textContent).toMatch(/Scheduled.*19m/)
    expect(within(row).getByRole('link', { name: EMBARGO.headline }).getAttribute('href'))
      .toBe(EMBARGO.permalink)
    expect(within(row).getByRole('link', { name: /Open the release sheet/ }).getAttribute('href'))
      .toBe(`/press/compose/${EMBARGO.id}`)
    expect(screen.getByRole('link', { name: 'New release' })).toBeTruthy()
  })

  it('never shows a non-member the embargoed release or the composer link', async () => {
    setPressMockScenario('noOrgs')
    const get = vi.spyOn(api, 'get')
    mountPress('/press')
    await rows()
    await waitFor(() => expect(get.mock.calls.some(c => c[0] === '/press/orgs')).toBe(true))
    expect(screen.queryByTestId('scheduled-row')).toBeNull()
    expect(screen.queryByText(EMBARGO.headline)).toBeNull()
    expect(screen.queryByRole('link', { name: 'New release' })).toBeNull()
    expect(get.mock.calls.some(c => c[0] === '/press/releases')).toBe(false)
  })

  it('W-2: an unrelated release does not re-read the scheduled list', async () => {
    const get = vi.spyOn(api, 'get')
    const { push } = mountPress('/press')
    await screen.findByTestId('scheduled-row')
    const reads = () => get.mock.calls.filter(c => c[0] === '/press/releases').length
    const before = reads()
    push('ContentPublished', newRelease())
    await waitFor(async () => expect(await rows()).toHaveLength(3))
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(reads()).toBe(before)
  })

  it('shows a member of another org nothing of an over-returned embargo', async () => {
    setPressMockScenario('harborOnly')
    const get = vi.spyOn(api, 'get')
    mountPress('/press')
    await rows()
    await screen.findByRole('link', { name: 'New release' })
    await waitFor(() => expect(get.mock.calls.some(c => c[0] === '/press/releases')).toBe(true))
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(screen.queryByTestId('scheduled-row')).toBeNull()
    expect(document.body.textContent).not.toContain(EMBARGO.headline)
  })

  it('pages older releases, with a readable Retry when a page fails', async () => {
    const older = Array.from({ length: MOCK_PRESS_PAGE_SIZE }, (_, i) => ({
      ...MOCK_PUBLISHED_RELEASE_CONTENT,
      id: `old-${i}`,
      slug: `old-${i}`,
      permalink: `/press/kestrel-county-em/old-${i}`,
      headline: `Older statement ${i}`,
      publishedScenarioTime: '2026-12-01T09:00:00-06:00',
    }))
    const unregister = registerMockPublicReleases(older)
    const real = api.get.bind(api)
    let failures = 1
    vi.spyOn(api, 'get').mockImplementation((url, config) => {
      const cursor = (config?.params as { cursor?: string } | undefined)?.cursor
      if (cursor !== undefined && failures-- > 0) return Promise.reject(axiosError(500))
      return real(url, config)
    })
    try {
      mountPress('/press')
      await waitFor(async () => expect(await rows()).toHaveLength(MOCK_PRESS_PAGE_SIZE))
      setScroll(600)
      await userEvent.click(screen.getByRole('button', { name: 'Older releases' }))
      // Shown, and said by the list's one region (not a second one of its own).
      await waitFor(() => expect(screen.getByTestId('live-region-announcer').textContent)
        .toBe('Older releases did not load.'))
      expect(screen.queryByRole('alert')).toBeNull()
      expect(await rows()).toHaveLength(MOCK_PRESS_PAGE_SIZE)
      await userEvent.click(screen.getByRole('button', { name: 'Retry older releases' }))
      await waitFor(async () => expect(await rows()).toHaveLength(MOCK_PRESS_PAGE_SIZE + 2))
      // Gone from the page, and from the region a virtual cursor would still read.
      expect(screen.queryByText('Older releases did not load.', { selector: 'p' })).toBeNull()
      expect(screen.getByTestId('live-region-announcer').textContent).toBe('')
      expect(screen.queryByRole('button', { name: /older releases/i })).toBeNull()
    } finally {
      unregister()
    }
  })

  it.each(['compose', 'approvals'])('S-1: a newsroom slugged "%s" is never linked', slug => {
    const [, kestrel] = MOCK_PRESS_OUTLETS
    const reserved = kestrel === undefined ? [] : [kestrel, { ...kestrel, slug }]
    expect(newsroomsOf(reserved).map(o => o.slug)).toEqual(['kestrel-county-em'])
  })

  it('does not bring a released-then-retracted release back as scheduled', async () => {
    const real = api.get.bind(api)
    let reads = 0
    vi.spyOn(api, 'get').mockImplementation((url, config) => {
      // The author's RETURNED list (story 10) shares the URL: only the scheduled reads count.
      if (url !== '/press/releases' || (config?.params as { state?: string } | undefined)?.state !== 'scheduled') {
        return real(url, config)
      }
      reads += 1
      return reads === 1
        ? real(url, config)
        : Promise.resolve({ data: [], status: 200, statusText: 'OK', headers: {}, config: {} })
    })
    const { push } = mountPress('/press')
    await screen.findByTestId('scheduled-row')
    push('ContentRetracted', {
      id: EMBARGO.id, channelId: 'press', permalink: EMBARGO.permalink,
      retractedScenarioTime: '2026-12-02T16:00:00-06:00',
    })
    await waitFor(() => expect(screen.queryByTestId('scheduled-row')).toBeNull())
    expect(document.body.textContent).not.toContain(EMBARGO.headline)
  })

  it('S-3: a frame during an in-flight read queues one follow-up after it', async () => {
    const real = api.get.bind(api)
    let release = () => {}
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    let reads = 0
    vi.spyOn(api, 'get').mockImplementation((url, config) => {
      // The author's RETURNED list (story 10) shares the URL: only the scheduled reads count.
      if (url !== '/press/releases' || (config?.params as { state?: string } | undefined)?.state !== 'scheduled') {
        return real(url, config)
      }
      reads += 1
      return reads === 1
        ? held.then(() => real(url, config))
        : Promise.resolve({ data: [], status: 200, statusText: 'OK', headers: {}, config: {} })
    })
    const { push } = mountPress('/press')
    await rows()
    await waitFor(() => expect(reads).toBe(1))
    // The first read (still in flight) will answer with the release as scheduled.
    push('ContentRetracted', {
      id: EMBARGO.id, channelId: 'press', permalink: EMBARGO.permalink,
      retractedScenarioTime: '2026-12-02T16:00:00-06:00',
    })
    release()
    await waitFor(() => expect(reads).toBe(2))
    await waitFor(() => expect(screen.queryByTestId('scheduled-row')).toBeNull())
  })

  it('W-2: focus goes to the first revealed release after "Show 1 new release"', async () => {
    const { push } = mountPress('/press')
    await rows()
    setScroll(600)
    push('ContentPublished', newRelease())
    await userEvent.click(await screen.findByRole('button', { name: 'Show 1 new release' }))
    await waitFor(() => expect(document.activeElement)
      .toBe(screen.getByRole('link', { name: 'Curfew lifts downtown' })))
  })

  it('is axe clean', async () => {
    const { container } = mountPress('/press')
    await screen.findByTestId('scheduled-row')
    expect(await seriousAxeViolations(container)).toEqual([])
  })
})

describe('an org newsroom', () => {
  it('shows only that org, under its letterhead, with a newsroom nav', async () => {
    const { container } = mountPress('/press/kestrel-county-em')
    await waitFor(async () => expect(await rows()).toHaveLength(1))
    expect(screen.getByRole('heading', { level: 1, name: 'Kestrel County EM' })).toBeTruthy()
    expect(screen.getByText('2200 Harbor Road, Fairhaven')).toBeTruthy()
    const nav = screen.getByRole('navigation', { name: 'Newsrooms' })
    expect(within(nav).getByRole('link', { name: 'Kestrel County EM' }).getAttribute('aria-current'))
      .toBe('page')
    expect(screen.queryByText(MOCK_HARBOR_RELEASE_CONTENT.headline)).toBeNull()
    expect(screen.queryByTestId('scheduled-row')).toBeNull()
    expect(await seriousAxeViolations(container)).toEqual([])
  })

  it("W-1: does not announce another org's release on a newsroom", async () => {
    const { push } = mountPress('/press/kestrel-county-em')
    await rows()
    push('ContentPublished', summaryFrame(MOCK_HARBOR_RELEASE_CONTENT, {
      id: 'harbor-live', slug: 'harbor-live',
      permalink: '/press/harbor-point-fire-rescue/harbor-live',
    }))
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(await rows()).toHaveLength(1)
    expect(screen.getByTestId('live-region-announcer').textContent).toBe('')
    // Its own release still is.
    push('ContentPublished', newRelease())
    await waitFor(() => expect(screen.getByTestId('live-region-announcer').textContent)
      .toContain('1 new release'))
  })

  it('says so when an org has no release', async () => {
    const { push } = mountPress('/press/kestrel-county-em')
    await rows()
    push('ContentRetracted', {
      id: MOCK_PUBLISHED_RELEASE_CONTENT.id, channelId: 'press',
      permalink: MOCK_PUBLISHED_RELEASE_CONTENT.permalink,
      retractedScenarioTime: '2026-12-02T16:00:00-06:00',
    })
    expect((await screen.findByTestId('press-empty')).textContent).toContain('has not issued')
  })

  it('an unknown or other-exercise slug is the ordinary not-found', async () => {
    mountPress('/press/another-exercise-org')
    expect(await screen.findByTestId('channel-not-found')).toBeTruthy()
  })

  it('the wire-room slug is the wire', async () => {
    mountPress('/press/wire-room')
    expect(await screen.findByRole('heading', { level: 1, name: 'The Wire Room' })).toBeTruthy()
    await waitFor(async () => expect(await rows()).toHaveLength(2))
  })
})

describe('a disabled channel', () => {
  it.each(['/press', '/press/kestrel-county-em', MOCK_PUBLISHED_RELEASE_CONTENT.permalink])(
    'is the ordinary not-found at %s',
    async path => {
      const real = api.get.bind(api)
      vi.spyOn(api, 'get').mockImplementation((url, config) => url === '/outlets'
        ? Promise.reject(axiosError(404, { status: 404, title: 'Not Found' }))
        : real(url, config))
      mountPress(path)
      expect(await screen.findByTestId('channel-not-found')).toBeTruthy()
    },
  )
})

describe('focus keys on the arrival, not the path (story 07 S-4)', () => {
  it('moves focus on "New release" after the first save adopted /press/compose/{id}', async () => {
    mountPress('/press/compose')
    const headline = await screen.findByRole('textbox', { name: 'Headline' })
    await userEvent.type(headline, 'S')
    await waitFor(() => expect(screen.getByTestId('where').textContent).toMatch(/compose\/.+/))
    expect(document.activeElement).toBe(headline)
    await userEvent.click(screen.getByRole('button', { name: 'go compose' }))
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/press/compose'))
    await waitFor(() => expect(document.activeElement?.tagName).toBe('H1'))
  })
})

describe('useListArrivals', () => {
  const row = (id: string, hour: number) =>
    ({ id, publishedScenarioTime: `2026-12-02T${hour}:00:00-06:00` })

  function arrivals(first: ReturnType<typeof row>[]) {
    return renderHook(({ items }) => useListArrivals(items, true), {
      initialProps: { items: first },
    })
  }

  it('does not count older pages after every listed row was retracted', () => {
    const view = arrivals([row('b', 14), row('a', 13)])
    view.rerender({ items: [] })
    view.rerender({ items: [row('older-2', 11), row('older-1', 10)] })
    expect(view.result.current).toBe(0)
  })

  it('counts a release that replaces the only row in the same batch', () => {
    const view = arrivals([row('a', 13)])
    view.rerender({ items: [row('b', 14)] })
    expect(view.result.current).toBe(1)
  })

  it('counts the first release of an empty list', () => {
    const view = arrivals([])
    view.rerender({ items: [row('a', 13)] })
    expect(view.result.current).toBe(1)
  })
})

describe('the approval gate on the wire (story 10)', () => {
  const RETURNED = MOCK_RETURNED_RELEASE_AUTHOR
  const badge = () => screen.findByRole('link', { name: 'Approvals (1)' })

  it.each(['/press', '/press/wire-room'])('carries the badge in the %s header', async path => {
    mountPress(path)
    const link = await badge()
    expect(link.getAttribute('href')).toBe('/press/approvals')
    expect(link.closest('header')?.textContent).toContain('The Wire Room')
    expect(screen.getAllByRole('link', { name: /^Approvals/ })).toHaveLength(1)
    expect(screen.queryByTestId('approvals-desk')).toBeNull()
  })

  it('shows a non-approver no badge', async () => {
    setApprovalMockViewer({ approver: false })
    mountPress('/press')
    await rows()
    await screen.findByTestId('returned-row')
    expect(screen.queryByRole('link', { name: /^Approvals/ })).toBeNull()
  })

  it('lists the author\u2019s returned release with the releases, not on a desk strip', async () => {
    mountPress('/press')
    const list = await screen.findByRole('list', { name: 'Your returned releases' })
    expect(within(list).getByRole('link', { name: RETURNED.headline }).getAttribute('href'))
      .toBe(`/press/compose/${RETURNED.id}`)
    expect(within(list).getByText('Returned for revision')).toBeTruthy()
    expect(screen.queryByRole('link', { name: /^Returned for revision:/ })).toBeNull()
  })

  const polite = () => Array.from(
    document.querySelectorAll(
      '[data-press-channel] [aria-live="polite"], [data-press-channel] [role="status"]',
    ),
  )

  it.each([
    ['the wire', '/press'],
    ['the wire by its slug', '/press/wire-room'],
    ['a newsroom', '/press/harbor-point-fire-rescue'],
  ])('announces a new request once, in the one region of %s', async (_, path) => {
    const { client } = mountPress(path)
    await screen.findByTestId('live-region-announcer')
    await waitFor(() => expect(client.getQueryData(['press', 'ex-1', 'approvals'])).toBeDefined())
    await waitFor(() => expect(polite()).toHaveLength(1))
    const live = screen.getByTestId('live-region-announcer')
    expect(polite()[0]).toBe(live)
    expect(live.textContent).toBe('')
    const real = api.get.bind(api)
    vi.spyOn(api, 'get').mockImplementation(async (url, config) => {
      const response = await real<{ pending?: { approvalId: string }[] }>(url, config)
      const first = response.data.pending?.[0]
      if (url !== '/press/approvals' || first === undefined) return response as never
      const pending = [...(response.data.pending ?? []), { ...first, approvalId: 'newly-arrived' }]
      return { ...response, data: { ...response.data, pending } } as never
    })
    await act(() => client.invalidateQueries({ queryKey: ['press', 'ex-1', 'approvals'] }))
    await waitFor(() => expect(live.textContent?.trim()).toBe('1 new release to approve'))
    expect(polite()).toEqual([live])
  })

  const returnedReads = (calls: readonly (readonly unknown[])[]) => calls.filter(([url, config]) =>
    url === '/press/releases'
    && (config as { params?: { state?: string } } | undefined)?.params?.state === 'returned')

  it('neither reads nor shows returned releases for a person in no org', async () => {
    setPressMockScenario('noOrgs')
    const get = vi.spyOn(api, 'get')
    mountPress('/press')
    await rows()
    await act(async () => {})
    expect(screen.queryByTestId('returned-row')).toBeNull()
    expect(returnedReads(get.mock.calls)).toEqual([])
  })

  it('drops another org\u2019s returned release even if the server over-returns it', async () => {
    setPressMockScenario('harborOnly')
    const real = api.get.bind(api)
    const get = vi.spyOn(api, 'get').mockImplementation(async (url, config) => {
      const state = (config?.params as { state?: string } | undefined)?.state
      if (url !== '/press/releases' || state !== 'returned') return real(url, config)
      return {
        data: [{
          ...RETURNED, orgPersonaId: MOCK_KESTREL_ORG.personaId, headline: 'Not yours to see',
        }],
      } as never
    })
    mountPress('/press')
    await rows()
    await waitFor(() => expect(returnedReads(get.mock.calls)).not.toEqual([]))
    await act(async () => {})
    expect(screen.queryByTestId('returned-row')).toBeNull()
    expect(document.body.textContent).not.toContain('Not yours to see')
  })

  it('keeps another org\u2019s returned release off the desk strip too', async () => {
    setPressMockScenario('harborOnly')
    const real = api.get.bind(api)
    vi.spyOn(api, 'get').mockImplementation(async (url, config) => {
      const state = (config?.params as { state?: string } | undefined)?.state
      if (url !== '/press/releases' || state !== 'returned') return real(url, config)
      return {
        data: [{
          ...RETURNED, orgPersonaId: MOCK_KESTREL_ORG.personaId, headline: 'Not yours to see',
        }],
      } as never
    })
    const { client } = mountPress('/press/compose')
    await screen.findByTestId('release-sheet')
    await waitFor(() => expect(client.getQueryData(['press', 'ex-1', 'returned'])).toHaveLength(1))
    await act(async () => {})
    expect(document.body.textContent).not.toContain('Not yours to see')
  })

  it.each(['/press', '/press/harbor-point-fire-rescue', '/press/compose'])(
    'reads the approval inbox once at load on %s', async path => {
      const get = vi.spyOn(api, 'get')
      mountPress(path)
      await screen.findByRole('link', { name: 'Approvals (1)' })
      await act(async () => {})
      expect(get.mock.calls.filter(c => c[0] === '/press/approvals')).toHaveLength(1)
    },
  )

  it('hides a returned release when the wire is filtered to another org', async () => {
    const get = vi.spyOn(api, 'get')
    mountPress('/press?org=kestrel-county-em')
    await rows()
    await waitFor(() => expect(returnedReads(get.mock.calls)).not.toEqual([]))
    await act(async () => {})
    expect(screen.queryByTestId('returned-row')).toBeNull()
  })

  it('speaks arrivals on the release page, and leaves the newsroom to its list', async () => {
    const release = mountPress(MOCK_PUBLISHED_RELEASE_CONTENT.permalink)
    // The page's own region takes them: no desk region beside it.
    expect(await screen.findByTestId('revise-announcer')).toBeTruthy()
    expect(screen.queryByTestId('desk-announcer')).toBeNull()
    release.unmount()
    mountPress('/press/kestrel-county-em')
    await screen.findByTestId('approvals-desk')
    expect(screen.queryByTestId('desk-announcer')).toBeNull()
  })
})

describe('the wire on the recovery path after a stream gap', () => {
  it('shows the returning releases to a scrolled reader, not behind "Show N new"', async () => {
    const { setHubState } = mountPress('/press')
    expect(await rows()).toHaveLength(2)
    setScroll(600)
    const real = api.get.bind(api)
    const get = vi.spyOn(api, 'get').mockImplementation((url, config) =>
      url === '/channels/press/content' ? Promise.reject(axiosError(500)) : real(url, config))
    act(() => {
      setHubState(HubConnectionState.Reconnecting)
      setHubState(HubConnectionState.Connected)
    })
    const retry = await screen.findByRole('button', { name: /try again/i })
    get.mockImplementation(real)
    await userEvent.click(retry)
    expect(await rows()).toHaveLength(2)
    expect(screen.queryByTestId('press-empty')).toBeNull()
    expect(screen.queryByRole('button', { name: /^show \d+ new/i })).toBeNull()
  })
})
