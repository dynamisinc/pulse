/**
 * ONE POLITE REGION PER PRESS PAGE (NFR-001), through the real channel element on the press
 * mocks: every state page has exactly one press region (`aria-live`, `status` or `alert`), and a
 * newly arrived approval request is spoken exactly once, in it. Composer pages have two.
 */
import { describe, expect, it, vi } from 'vitest'
import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { QueryClient } from '@tanstack/react-query'
import { api } from '@/core/services/api'
import { axiosError } from '@/features/channels/data/dataTestUtils'
import { approvalInboxKey } from './approval/useApprovals'
import {
  MOCK_PENDING_RELEASE_AUTHOR,
  MOCK_PUBLISHED_RELEASE_CONTENT,
  MOCK_RETURNED_RELEASE_AUTHOR,
  MOCK_RETRACTED_RELEASE_TOMBSTONE,
  pressMockAdapter,
} from './mocks'
import { MOCK_PRESS_PAGE_SIZE, registerMockPublicReleases } from './mocks/pressPublicMock'
import { installReadHarness, mountPress } from './testing/readHarness'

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

const REGIONS = '[aria-live], [role="status"], [role="alert"]'
const ARRIVAL = '1 new release to approve'
const SLOW = { timeout: 8000 }

const channel = () => document.querySelector<HTMLElement>('[data-press-channel]') as HTMLElement
const regions = () => Array.from(channel().querySelectorAll<HTMLElement>(REGIONS))
const spoken = () => regions().map(region => region.textContent ?? '').join('|')

/** Counts how often a region in the channel comes to hold `sentence`. */
function listenFor(sentence: string) {
  const heard = { times: 0 }
  const last = new Map<Element, string>()
  const read = () => {
    for (const region of regions()) {
      const text = region.textContent ?? ''
      if (text !== last.get(region) && text.includes(sentence)) heard.times += 1
      last.set(region, text)
    }
  }
  const observer = new MutationObserver(read)
  observer.observe(channel(), { subtree: true, childList: true, characterData: true })
  return { heard, stop: () => observer.disconnect() }
}

/** An author submits a release while the page is open. */
async function arrive(client: QueryClient) {
  await waitFor(() => expect(client.getQueryData(approvalInboxKey('ex-1'))).toBeDefined(), SLOW)
  const config = { adapter: pressMockAdapter }
  const path = `/press/releases/${MOCK_RETURNED_RELEASE_AUTHOR.id}`
  const { data } = await api.get<{ version: number }>(path, config)
  await api.post(`${path}/publish`, { confirmed: true, version: data.version }, config)
  await act(() => client.invalidateQueries({ queryKey: approvalInboxKey('ex-1') }))
}

async function expectOneRegionHearingTheDesk(client: QueryClient) {
  await waitFor(() => expect(regions()).toHaveLength(1), SLOW)
  const listener = listenFor(ARRIVAL)
  await arrive(client)
  await waitFor(() => expect(spoken()).toContain(ARRIVAL), SLOW)
  await act(async () => { await new Promise(done => setTimeout(done, 100)) })
  listener.stop()
  expect(regions()).toHaveLength(1)
  expect(listener.heard.times).toBe(1)
}

type Answer = 'hang' | number

/** Makes the reads whose URL matches hang or fail; everything else answers as usual. */
function breakReads(matches: (url: string, params: unknown) => boolean, answer: Answer) {
  const real = api.get.bind(api)
  return vi.spyOn(api, 'get').mockImplementation((url, config) => {
    if (!matches(url, config?.params)) return real(url, config)
    return answer === 'hang'
      ? new Promise(() => {})
      : Promise.reject(axiosError(answer, { status: answer }))
  })
}

const only = (path: string) => (url: string) => url === path
const PENDING = MOCK_PENDING_RELEASE_AUTHOR.id
const published = MOCK_PUBLISHED_RELEASE_CONTENT

describe('composer state pages', () => {
  it.each([
    ['compose after EndEx', '/press/compose', true, 'ended', 'The exercise has ended'],
    [
      'revise after EndEx',
      `/press/compose/${PENDING}/revise`, true, 'ended', 'The exercise has ended',
    ],
    ['an unknown draft', '/press/compose/nope', false, 'notFound', 'That release is not available'],
    [
      'an unknown release to update',
      '/press/compose/nope/revise', false, 'notFound', 'That release is not available',
    ],
  ])('%s: one region says the state', async (_name, path, ended, kind, words) => {
    const { client } = mountPress(path, { ended })
    expect(await screen.findByTestId(`composer-state-${kind}`, {}, SLOW)).toBeTruthy()
    await waitFor(() => expect(spoken()).toContain(words))
    await expectOneRegionHearingTheDesk(client)
  }, 20_000)

  it.each([
    ['loading', 'hang', 'loading', ''],
    ['failed', 500, 'error', 'The release sheet did not open'],
  ] as const)('the sheet %s: one region', async (_name, answer, kind, words) => {
    breakReads(only('/press/orgs'), answer)
    const { client } = mountPress('/press/compose')
    expect(await screen.findByTestId(`composer-state-${kind}`, {}, SLOW)).toBeTruthy()
    await waitFor(() => expect(spoken()).toContain(words))
    await expectOneRegionHearingTheDesk(client)
  }, 20_000)

  it('says the state that replaces the loading one', async () => {
    let fail = () => {}
    const real = api.get.bind(api)
    vi.spyOn(api, 'get').mockImplementation((url, config) => url === '/press/releases/nope'
      ? new Promise((_resolve, reject) => { fail = () => reject(axiosError(404, { status: 404 })) })
      : real(url, config))
    mountPress('/press/compose/nope')
    await screen.findByTestId('composer-state-loading')
    await waitFor(() => expect(regions()).toHaveLength(1))
    expect(spoken()).toBe('')
    await act(async () => { fail() })
    await waitFor(() => expect(spoken()).toContain('That release is not available'), SLOW)
  })
})

describe('approval pages', () => {
  const review = `/press/approvals/${PENDING}`
  const reviewRead = `/press/approvals/${PENDING}`

  it.each([
    ['not waiting', 404, 'That release is not waiting for your approval.'],
    ['failed', 500, 'The release did not open.'],
    ['loading', 'hang', ''],
  ] as const)('review %s: one region', async (_name, answer, words) => {
    breakReads(only(reviewRead), answer)
    const { client } = mountPress(review)
    if (words !== '') await waitFor(() => expect(spoken()).toContain(words), SLOW)
    else expect(await screen.findByText('Opening the release.')).toBeTruthy()
    await expectOneRegionHearingTheDesk(client)
  }, 20_000)

  it('the loaded review: one region', async () => {
    const { client } = mountPress(review)
    await screen.findByTestId('review-paper')
    await expectOneRegionHearingTheDesk(client)
  }, 20_000)

  // The inbox read IS the desk's source: with no list there is no arrival to speak.
  it.each([
    ['loading', 'hang', ''],
    ['failed', 500, 'The approval list did not open.'],
  ] as const)('inbox %s: one region', async (_name, answer, words) => {
    breakReads(only('/press/approvals'), answer)
    mountPress('/press/approvals')
    await screen.findByRole('heading', { level: 1, name: 'Approvals' })
    if (words !== '') await waitFor(() => expect(spoken()).toContain(words), SLOW)
    await waitFor(() => expect(regions()).toHaveLength(1))
  }, 20_000)

  it('the loaded inbox: one region', async () => {
    const { client } = mountPress('/press/approvals')
    await screen.findByTestId('approval-row')
    await expectOneRegionHearingTheDesk(client)
  }, 20_000)
})

describe('read pages', () => {
  const content = (url: string) => url.startsWith('/channels/press/content')

  it.each([
    ['the wire', '/press'],
    ['a newsroom', '/press/kestrel-county-em'],
    ['a release', published.permalink],
  ])('%s loading: one region', async (_name, path) => {
    breakReads(only('/outlets'), 'hang')
    const { client } = mountPress(path)
    await screen.findByTestId('press-loading')
    await expectOneRegionHearingTheDesk(client)
  }, 20_000)

  it.each([
    ['the wire', '/press', only('/outlets')],
    ['a newsroom', '/press/kestrel-county-em', only('/outlets')],
    ['a release', published.permalink, only('/outlets')],
    ['the list', '/press', content],
  ])('%s failed: one region says so', async (_name, path, matches) => {
    breakReads(matches, 500)
    const { client } = mountPress(path)
    await screen.findByTestId('press-error', {}, SLOW)
    await waitFor(() => expect(spoken()).toContain('The wire did not load'))
    await expectOneRegionHearingTheDesk(client)
  }, 20_000)

  it('a withdrawn release: one region', async () => {
    const { client } = mountPress(MOCK_RETRACTED_RELEASE_TOMBSTONE.permalink)
    await screen.findByTestId('release-tombstone')
    await expectOneRegionHearingTheDesk(client)
  }, 20_000)

  it('older releases that did not load are said in the list\u2019s region', async () => {
    const unregister = registerMockPublicReleases(
      Array.from({ length: MOCK_PRESS_PAGE_SIZE }, (_, i) => ({
        ...published,
        id: `old-${i}`,
        slug: `old-${i}`,
        permalink: `/press/kestrel-county-em/old-${i}`,
        publishedScenarioTime: '2026-12-01T09:00:00-06:00',
      })),
    )
    const paging = (_url: string, params: unknown) =>
      (params as { cursor?: string } | undefined)?.cursor !== undefined
    breakReads(paging, 500)
    try {
      const { client } = mountPress('/press')
      await userEvent.click(
        await screen.findByRole('button', { name: 'Older releases' }, SLOW),
      )
      await waitFor(() => expect(spoken()).toContain('Older releases did not load.'), SLOW)
      await expectOneRegionHearingTheDesk(client)
    } finally {
      unregister()
    }
  }, 20_000)
})

describe('the composer (two regions, no third)', () => {
  it('says a refused link address in its own region', async () => {
    mountPress('/press/compose')
    await screen.findByTestId('release-sheet', {}, SLOW)
    await userEvent.click(screen.getByRole('button', { name: 'Link' }))
    await userEvent.type(screen.getByLabelText('Link address'), 'javascript:x{Enter}')
    await waitFor(() =>
      expect(screen.getByTestId('composer-live').textContent).toContain('Use a web address'))
    expect(regions()).toHaveLength(2)
  }, 20_000)

  it('shows upload progress without a third region', async () => {
    const real = api.post.bind(api)
    vi.spyOn(api, 'post').mockImplementation((url, body, config) => url === '/media'
      ? new Promise(() => {})
      : real(url, body, config))
    mountPress('/press/compose')
    await screen.findByTestId('release-sheet', {}, SLOW)
    await userEvent.upload(
      screen.getByTestId('image-input'), new File(['x'], 'dock.png', { type: 'image/png' }),
    )
    expect(await screen.findByText(/^Uploading \d+%$/)).toBeTruthy()
    expect(screen.getByTestId('composer-live').textContent).toContain('Uploading dock.png.')
    expect(regions()).toHaveLength(2)
  }, 20_000)
})
