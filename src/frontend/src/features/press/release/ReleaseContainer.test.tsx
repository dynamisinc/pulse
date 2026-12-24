/**
 * Story 09: the release permalink. AC "Release page" (PRS-011), "Revision markers" (PRS-005,
 * COR-053), "Author-visible embargo" (permalink), "Retracted tombstone" (XC-010), "Watermark",
 * "Telemetry" (XC-004), "Isolation", "Accessibility".
 */
import { describe, expect, it, vi } from 'vitest'
import { act, cleanup, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HubConnectionState } from '@microsoft/signalr'
import { axiosError } from '@/features/channels/data/dataTestUtils'
import { api } from '@/core/services/api'
import { getEmittedTelemetryEvents } from '@/core/telemetry'
import { pinScenarioClock, seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import {
  MOCK_EMBARGOED_RELEASE_AUTHOR,
  MOCK_PUBLISHED_RELEASE_CONTENT,
  MOCK_RETRACTED_RELEASE_TOMBSTONE,
  setPressMockScenario,
} from '../mocks'
import { registerMockPublicReleases } from '../mocks/pressPublicMock'
import { MOCK_HARBOR_RELEASE_CONTENT } from '../mocks/publicFixtures'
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

const PUBLISHED = MOCK_PUBLISHED_RELEASE_CONTENT
const EMBARGO = MOCK_EMBARGOED_RELEASE_AUTHOR
const EMBARGO_PATH = EMBARGO.permalink ?? ''
const views = () => getEmittedTelemetryEvents().filter(e => e.eventType === 'article_view')

describe('the release page', () => {
  it('renders letterhead, line, dateline, headline, contact, body and attachment', async () => {
    mountPress(PUBLISHED.permalink)
    const paper = await screen.findByTestId('release-paper')
    expect(screen.getByRole('main')).toBeTruthy()
    expect(within(paper).getByRole('heading', { level: 1, name: PUBLISHED.headline })).toBeTruthy()
    expect(within(paper).getByText('For immediate release')).toBeTruthy()
    expect(paper.textContent).toContain('FAIRHAVEN, Ga. \u2014')
    expect(within(paper).getByTestId('scenario-dateline').textContent).toMatch(/2:25/)
    expect(paper.textContent).not.toMatch(/2031/)
    expect(paper.textContent).toContain('2200 Harbor Road')
    const contact = within(paper).getByRole('region', { name: 'Media contact' })
    expect(contact.textContent).toContain('Dana Whitfield, Public Information Officer')
    expect(contact.textContent).toContain('pio@kestrelem.example')
    expect(within(paper).getByTestId('sanitized-body').textContent).toContain('two shelters')
    const link = within(paper).getByRole('link', {
      name: 'Download PDF: shelter-locations.pdf, 180 KB',
    })
    expect(link.getAttribute('href')).toContain('/media/')
    expect(link.getAttribute('download')).toBe('shelter-locations.pdf')
    const described = link.getAttribute('aria-describedby') ?? ''
    expect(document.getElementById(described)?.textContent).toBe('(opens in a new tab)')
    expect(paper.querySelector('iframe, embed, object')).toBeNull()
    // No images: the paper itself reserves the watermark slot (NFR-008).
    expect(within(paper).getByTestId('watermark-slot')).toBeTruthy()
    expect(within(paper).queryByText(/Join the discussion/)).toBeNull()
    expect(within(paper).queryByTestId('revision-marker')).toBeNull()
    expect(paper.textContent).not.toMatch(/breaking|sponsored/i)
  })

  it('shows an update marker in scenario time with its note', async () => {
    mountPress(MOCK_HARBOR_RELEASE_CONTENT.permalink)
    const marker = await screen.findByTestId('revision-marker')
    expect(marker.textContent).toMatch(/Updated 1:05\s?PM \u2014 Both directions are now open\./)
  })

  it('images reserve the slot on the media, and a paired post links to Pulse', async () => {
    const unregister = registerMockPublicReleases([{
      ...PUBLISHED,
      id: 'with-image',
      slug: 'with-image',
      permalink: '/press/kestrel-county-em/with-image',
      pairedPostId: 'post-9',
      // A silent rewrite: the stamp moved, no revision entry.
      updatedScenarioTime: '2026-12-02T15:00:00-06:00',
      media: [{
        id: 'img-1', kind: 'image', role: 'inline', url: '/media/img-1', posterUrl: null,
        contentType: 'image/jpeg', width: 800, height: 450, durationSec: null,
        alt: 'Shelter entrance', caption: null,
      }],
    }])
    try {
      mountPress('/press/kestrel-county-em/with-image')
      const paper = await screen.findByTestId('release-paper')
      expect(within(paper).getByRole('img', { name: 'Shelter entrance' })).toBeTruthy()
      expect(within(paper).getAllByTestId('watermark-slot')).toHaveLength(1)
      expect(within(paper).getByRole('link', { name: 'Join the discussion on Pulse' })
        .getAttribute('href')).toContain('post-9')
      expect(within(paper).queryByTestId('revision-marker')).toBeNull()
      expect(paper.textContent).not.toMatch(/Updated/)
    } finally {
      unregister()
    }
  })

  it('emits article_view with kind release once per session and item', async () => {
    const first = mountPress(PUBLISHED.permalink)
    await screen.findByTestId('release-paper')
    await waitFor(() => expect(views()).toHaveLength(1))
    expect(views()[0]).toMatchObject({
      channel: 'press',
      payload: { kind: 'release' },
      target: { entityType: 'content_item', entityId: PUBLISHED.id },
    })
    first.unmount()
    document.title = ''
    mountPress(PUBLISHED.permalink)
    await screen.findByTestId('release-paper')
    // The title effect runs in the same flush as the view effect: once it has, the hook ran.
    await waitFor(() => expect(document.title).toBe(PUBLISHED.headline))
    expect(views()).toHaveLength(1)
  })

  it('list scrolling emits nothing', async () => {
    mountPress('/press')
    await screen.findAllByTestId('release-row')
    setScroll(600)
    await act(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())))
    expect(window.scrollY).toBe(600)
    expect(getEmittedTelemetryEvents()).toHaveLength(0)
  })

  it('a cross-exercise or unknown permalink is the ordinary not-found', async () => {
    mountPress('/press/kestrel-county-em/from-another-exercise')
    expect(await screen.findByTestId('channel-not-found')).toBeTruthy()
  })

  it('is axe clean', async () => {
    const { container } = mountPress(PUBLISHED.permalink)
    await screen.findByTestId('release-paper')
    expect(await seriousAxeViolations(container)).toEqual([])
  })
})

/** The not-found on screen is byte-for-byte the one any unknown permalink gets (XC-001/002). */
async function expectOrdinaryNotFound() {
  const seen = screen.getByTestId('channel-not-found').outerHTML
  expect(screen.queryByTestId('press-loading')).toBeNull()
  expect(screen.queryByTestId('press-error')).toBeNull()
  cleanup()
  mountPress('/press/kestrel-county-em/no-such-release')
  expect((await screen.findByTestId('channel-not-found')).outerHTML).toBe(seen)
}

/** The author's RETURNED list shares the URL: only the scheduled reads count. */
const isScheduledRead = ([url, config]: readonly unknown[]) => url === '/press/releases'
  && (config as { params?: { state?: string } } | undefined)?.params?.state === 'scheduled'

const emptyList = { data: [], status: 200, statusText: 'OK', headers: {}, config: {} }

describe('an embargoed permalink', () => {
  it('S-2: a member waits for the list in flight instead of flashing not-found', async () => {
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
      // First: a list without it (cached). Second: held, then the real one.
      return reads === 1 ? Promise.resolve(emptyList) : held.then(() => real(url, config))
    })
    mountPress('/press', { goTo: EMBARGO_PATH })
    await screen.findAllByTestId('release-row')
    await waitFor(() => expect(reads).toBe(1))
    await userEvent.click(screen.getByRole('button', { name: 'go to' }))
    await waitFor(() => expect(reads).toBe(2))
    expect(await screen.findByTestId('press-loading')).toBeTruthy()
    expect(screen.queryByTestId('channel-not-found')).toBeNull()
    release()
    expect(await screen.findByTestId('scheduled-banner')).toBeTruthy()
  })

  it('keeps the same not-found node through a reconnect re-read', async () => {
    const get = vi.spyOn(api, 'get')
    const { setHubState } = mountPress('/press/kestrel-county-em/no-such-release')
    const notFound = await screen.findByTestId('channel-not-found')
    const reads = () => get.mock.calls.filter(isScheduledRead).length
    const before = reads()
    setHubState(HubConnectionState.Reconnecting)
    setHubState(HubConnectionState.Connected)
    await waitFor(() => expect(reads()).toBeGreaterThan(before))
    expect(screen.queryByTestId('press-loading')).toBeNull()
    expect(screen.getByTestId('channel-not-found')).toBe(notFound)
  })

  it('S-1: a failed re-read at embargo lift offers a retry, not a not-found', async () => {
    const { push } = mountPress(EMBARGO_PATH)
    await screen.findByTestId('scheduled-banner')
    const lifted = {
      ...PUBLISHED,
      id: EMBARGO.id,
      slug: EMBARGO_PATH.split('/').pop() ?? '',
      permalink: EMBARGO_PATH,
      headline: EMBARGO.headline,
    }
    const unregister = registerMockPublicReleases([lifted])
    const real = api.get.bind(api)
    let broken = true
    vi.spyOn(api, 'get').mockImplementation((url, config) => {
      if (url === '/press/releases') return Promise.resolve(emptyList)
      return broken && url.startsWith('/channels/press/content/')
        ? Promise.reject(axiosError(500))
        : real(url, config)
    })
    try {
      push('ContentPublished', summaryFrame(lifted, {}))
      await screen.findByTestId('press-error')
      expect(screen.queryByTestId('channel-not-found')).toBeNull()
      broken = false
      await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
      expect(await screen.findByTestId('release-paper')).toBeTruthy()
    } finally {
      unregister()
    }
  })

  it('shows the org member the release with the chip and the hold line', async () => {
    pinScenarioClock('2026-12-03T11:41:00Z')
    const { container } = mountPress(EMBARGO_PATH)
    const banner = await screen.findByTestId('scheduled-banner')
    expect(within(banner).getByTestId('scheduled-chip').textContent).toMatch(/19m/)
    expect(screen.getByRole('heading', { level: 1, name: EMBARGO.headline })).toBeTruthy()
    expect(screen.getByText(/^Embargoed \u2014 hold until/).textContent).toMatch(/6:00/)
    expect(screen.queryByText('For immediate release')).toBeNull()
    expect(views()).toHaveLength(0)
    expect(await seriousAxeViolations(container)).toEqual([])
  })

  it('is the ordinary not-found for a non-member', async () => {
    setPressMockScenario('noOrgs')
    const get = vi.spyOn(api, 'get')
    mountPress(EMBARGO_PATH)
    expect(await screen.findByTestId('channel-not-found')).toBeTruthy()
    expect(screen.queryByText(EMBARGO.headline)).toBeNull()
    expect(screen.queryByTestId('scheduled-chip')).toBeNull()
    expect(get.mock.calls.some(isScheduledRead)).toBe(false)
    await expectOrdinaryNotFound()
  })

  it('is the not-found for a member of another org, even if the server over-returns', async () => {
    setPressMockScenario('harborOnly')
    const get = vi.spyOn(api, 'get')
    mountPress(EMBARGO_PATH)
    expect(await screen.findByTestId('channel-not-found')).toBeTruthy()
    expect(get.mock.calls.some(isScheduledRead)).toBe(true)
    expect(document.body.textContent).not.toContain(EMBARGO.headline)
    expect(screen.queryByTestId('scheduled-chip')).toBeNull()
    await expectOrdinaryNotFound()
  })

  it('goes from the preview to the published page without flashing not-found', async () => {
    const { push } = mountPress(EMBARGO_PATH)
    await screen.findByTestId('scheduled-banner')
    const lifted = {
      ...PUBLISHED,
      id: EMBARGO.id,
      slug: EMBARGO_PATH.split('/').pop() ?? '',
      permalink: EMBARGO_PATH,
      headline: EMBARGO.headline,
    }
    let flashed = false
    const watcher = new MutationObserver(() => {
      if (screen.queryByTestId('channel-not-found') !== null) flashed = true
    })
    watcher.observe(document.body, { childList: true, subtree: true })
    const unregister = registerMockPublicReleases([lifted])
    // The author list no longer holds it as scheduled.
    const real = api.get.bind(api)
    // The public read is HELD, so the scheduled list answers first: the race that flashed.
    let release = () => {}
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    vi.spyOn(api, 'get').mockImplementation((url, config) => {
      if (url === '/press/releases') {
        return Promise.resolve({ data: [], status: 200, statusText: 'OK', headers: {}, config: {} })
      }
      return url.startsWith('/channels/press/content/')
        ? held.then(() => real(url, config))
        : real(url, config)
    })
    try {
      push('ContentPublished', summaryFrame(lifted, {}))
      await screen.findByTestId('press-loading')
      expect(screen.queryByTestId('channel-not-found')).toBeNull()
      release()
      await screen.findByTestId('release-paper')
      await waitFor(() => expect(screen.queryByTestId('scheduled-banner')).toBeNull())
      expect(flashed).toBe(false)
    } finally {
      watcher.disconnect()
      unregister()
    }
  })

  it('is the not-found once a cancelled embargo leaves nothing public', async () => {
    const { push } = mountPress(EMBARGO_PATH)
    await screen.findByTestId('scheduled-banner')
    const real = api.get.bind(api)
    vi.spyOn(api, 'get').mockImplementation((url, config) => url === '/press/releases'
      ? Promise.resolve({ data: [], status: 200, statusText: 'OK', headers: {}, config: {} })
      : real(url, config))
    push('ContentRetracted', {
      id: EMBARGO.id, channelId: 'press', permalink: EMBARGO_PATH,
      retractedScenarioTime: '2026-12-02T16:00:00-06:00',
    })
    expect(await screen.findByTestId('channel-not-found')).toBeTruthy()
  })
})

describe('a retracted release', () => {
  it('shows the withdrawn tombstone with no headline, in scenario time', async () => {
    const { container } = mountPress(MOCK_RETRACTED_RELEASE_TOMBSTONE.permalink)
    const stone = await screen.findByTestId('release-tombstone')
    expect(within(stone).getByRole('heading', { level: 1 }).textContent)
      .toContain('This release has been withdrawn')
    expect(within(stone).getByTestId('scenario-dateline').textContent).toMatch(/5:30/)
    expect(views()).toHaveLength(0)
    expect(await seriousAxeViolations(container)).toEqual([])
  })

  it('swaps a live page for the tombstone on ContentRetracted', async () => {
    const { push } = mountPress(PUBLISHED.permalink)
    await screen.findByTestId('release-paper')
    push('ContentRetracted', {
      id: PUBLISHED.id, channelId: 'press', permalink: PUBLISHED.permalink,
      retractedScenarioTime: '2026-12-02T16:00:00-06:00',
    })
    await screen.findByTestId('release-tombstone')
    expect(screen.queryByText(PUBLISHED.headline)).toBeNull()
  })
})
