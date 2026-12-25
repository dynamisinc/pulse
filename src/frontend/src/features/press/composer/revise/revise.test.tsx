/**
 * Story 11: revise a published release (author side). Entry visibility by role, the one confirm,
 * the visible marker and versions, the stale-version prompt, the no-retract assertion, a11y.
 * The real channel, hooks, guards and press mock adapters run.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor, within, cleanup } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, MemoryRouter, RouterProvider } from 'react-router-dom'
import { HOLD_MS } from '@/features/channels/primitives/announcer/LiveRegionAnnouncer'
import { DeskSinkContext, type DeskSink } from '../../approval/deskAnnounce'
import { setExerciseClock } from '@/core/clock'
import { api } from '@/core/services/api'
import { axiosError } from '@/features/channels/data/dataTestUtils'
import { seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import {
  MOCK_EMBARGOED_RELEASE_AUTHOR,
  MOCK_KESTREL_ORG,
  MOCK_PUBLISHED_RELEASE_AUTHOR,
  MOCK_PUBLISHED_RELEASE_CONTENT,
  MOCK_RETURNED_RELEASE_AUTHOR,
  setPressMockScenario,
} from '../../mocks'
import { MOCK_HARBOR_RELEASE_CONTENT } from '../../mocks/publicFixtures'
import { PressChannel } from '../../PressChannel'
import { matchPressRoute } from '../../routeTable'
import { installReadHarness, mountPress } from '../../testing/readHarness'
import {
  EXERCISE_ENDED_WRITE_MESSAGE,
} from '@/features/participant-shell/writeGate'
import { ENDED_SHEET_TEXT } from '../sheet/endedText'
import { PINNED_ISO } from '../sheet/testing/composerTestUtils'
import { VERSION_UNAVAILABLE, VERSIONS_UNAVAILABLE } from './PreviousVersions'
import { fieldsFromRelease, toWriteRequest, attachedAltOf } from '../sheet/draftModel'
import { fetchRelease } from '../../data'
import { ReleaseOwnerTools } from './ReleaseOwnerTools'
import { reviseRelease } from './reviseApi'
import { RELEASE_UPDATED_STATE, revisePath } from './revisePath'
import { HELD_TEXT, IN_DOUBT_TEXT, NOTHING_CHANGED_REASON } from './reviseText'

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
const ID = PUBLISHED.id
const REVISE = revisePath(ID)
const UPDATE_LINK = /^Update this release/
const FORBIDDEN = /retract|withdraw|take ?down|unpublish|quiet|silent|correction/i

const controls = () => [
  ...screen.queryAllByRole('button'), ...screen.queryAllByRole('link'),
  ...screen.queryAllByRole('radio'), ...screen.queryAllByRole('option'),
].map(el => `${el.getAttribute('aria-label') ?? ''} ${el.textContent ?? ''}`)

/** No retract, withdraw, correction or quiet-rewrite lever anywhere on screen (Q6). */
const expectNoForbiddenControls = () => {
  expect(controls().length).toBeGreaterThan(0)
  expect(controls().filter(c => FORBIDDEN.test(c))).toEqual([])
}

const headline = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Headline' })
const updateButton = () => screen.getByRole('button', { name: 'Update release' })

async function openSheet(path = REVISE) {
  const result = mountPress(path)
  await screen.findByTestId('revise-panel')
  expectNoForbiddenControls()
  return result
}

async function retype(text: string) {
  await userEvent.clear(headline())
  await userEvent.type(headline(), text)
}

async function confirmUpdate() {
  await userEvent.click(updateButton())
  const dialog = await screen.findByRole('dialog')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Post update' }))
}

/** A colleague updates the release while the sheet is open. */
async function colleagueRevises(nextHeadline: string) {
  const current = await fetchRelease(ID)
  const fields = { ...fieldsFromRelease(current, MOCK_KESTREL_ORG), headline: nextHeadline }
  await reviseRelease(ID, {
    note: 'Colleague change',
    fields: toWriteRequest(fields, MOCK_KESTREL_ORG, current.version, attachedAltOf(current)),
  })
}

describe('the entry point', () => {
  it('shows on the permalink for a member of the publishing org, with no retract control', async () => {
    mountPress(PUBLISHED.permalink)
    const link = await screen.findByRole('link', { name: UPDATE_LINK })
    expect(link.getAttribute('href')).toBe(REVISE)
    expect(controls().filter(c => FORBIDDEN.test(c))).toEqual([])
  })

  it('shows on the wire row, and on the newsroom row', async () => {
    mountPress('/press/kestrel-county-em')
    const link = await screen.findByRole('link', { name: `Update this release: ${PUBLISHED.headline}` })
    expect(link.getAttribute('href')).toBe(REVISE)
    expect(controls().filter(c => FORBIDDEN.test(c))).toEqual([])
  })

  it.each([
    ['a reader who releases for no org', 'noOrgs' as const],
    ['a press officer of another org', 'harborOnly' as const],
  ])('is absent for %s', async (_who, scenario) => {
    setPressMockScenario(scenario)
    const get = vi.spyOn(api, 'get')
    mountPress(PUBLISHED.permalink)
    await screen.findByTestId('release-paper')
    await waitFor(() => expect(get.mock.calls.some(c => c[0] === '/press/orgs')).toBe(true))
    await new Promise(done => setTimeout(done, 20))
    expect(screen.queryByRole('link', { name: UPDATE_LINK })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Previous versions' })).toBeNull()
  })

  it('gives a non-officer the read-only state on the revise address', async () => {
    setPressMockScenario('noOrgs')
    mountPress(REVISE)
    expect(await screen.findByTestId('composer-state-readOnly')).toBeTruthy()
    expect(screen.queryByTestId('release-sheet')).toBeNull()
  })

  it('gives the not-found state for an unknown release', async () => {
    mountPress(revisePath('nope'))
    expect(await screen.findByTestId('composer-state-notFound')).toBeTruthy()
  })

  it('sends an unpublished release to its ordinary sheet', async () => {
    mountPress(revisePath(MOCK_RETURNED_RELEASE_AUTHOR.id))
    await screen.findByTestId('release-sheet')
    expect(screen.getByTestId('where').textContent).toBe(`/press/compose/${MOCK_RETURNED_RELEASE_AUTHOR.id}`)
    expect(screen.queryByTestId('revise-panel')).toBeNull()
    expect(revisePath(MOCK_EMBARGOED_RELEASE_AUTHOR.id)).toContain('/revise')
    expect(matchPressRoute(REVISE)).toEqual({ kind: 'revise', releaseId: ID })
  })
})

describe('revising', () => {
  it('opens an editable sheet, saves nothing on its own, and keeps the dateline', async () => {
    const put = vi.spyOn(api, 'put')
    const post = vi.spyOn(api, 'post')
    await openSheet()
    expect(headline().value).toBe(PUBLISHED.headline)
    expect(headline().readOnly).toBe(false)
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Dateline' }).readOnly).toBe(true)
    await retype('County opens three emergency shelters')
    await userEvent.tab()
    await new Promise(done => setTimeout(done, 120))
    expect(put).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
  })

  it('will not post an unchanged release', async () => {
    const post = vi.spyOn(api, 'post')
    await openSheet()
    expect(updateButton().getAttribute('aria-disabled')).toBe('true')
    expect(screen.getByText(NOTHING_CHANGED_REASON)).toBeTruthy()
    await userEvent.click(updateButton())
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(post).not.toHaveBeenCalled()
  })

  it('asks once, naming the Updated marker in scenario time; cancelling sends nothing', async () => {
    const post = vi.spyOn(api, 'post')
    await openSheet()
    await retype('County opens three emergency shelters')
    await userEvent.click(updateButton())
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toMatch(/Updated 10:05\s?AM.{1,3}marker will appear/)
    expect(dialog.textContent).not.toMatch(/2031/)
    expectNoForbiddenControls()
    expect(dialog.contains(document.activeElement)).toBe(true)
    await userEvent.tab()
    await userEvent.tab()
    await userEvent.tab()
    expect(dialog.contains(document.activeElement)).toBe(true)
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(updateButton())
    expect(post).not.toHaveBeenCalled()
  })

  it('posts one update and closes to the page with the marker, note and announcement', async () => {
    const post = vi.spyOn(api, 'post')
    await openSheet()
    await retype('County opens three emergency shelters')
    await userEvent.type(
      screen.getByRole('textbox', { name: 'Note to readers (optional)' }),
      'Corrected the shelter address',
    )
    await confirmUpdate()
    const marker = await screen.findByTestId('revision-marker')
    expect(marker.textContent).toMatch(/Updated 10:05\s?AM/)
    expect(marker.textContent).toContain('Corrected the shelter address')
    expect(screen.getByTestId('where').textContent).toBe(PUBLISHED.permalink)
    expect(screen.getByRole('heading', { level: 1, name: 'County opens three emergency shelters' }))
      .toBeTruthy()
    await waitFor(() => expect(screen.getByTestId('revise-announcer').textContent).toBe('Release updated.'))
    // The release page's own view telemetry also posts: count the press calls only.
    const writes = post.mock.calls.filter(c => c[0].startsWith('/press/'))
    expect(writes).toHaveLength(1)
    const [url, body] = writes[0] ?? []
    expect(url).toBe(`/press/releases/${ID}/revise`)
    // No kind: the server reads that as `update`. No exercise id, no staff lever.
    expect(Object.keys(body as object).sort()).toEqual(['fields', 'note'])
    expect(body).toMatchObject({
      note: 'Corrected the shelter address',
      fields: { version: MOCK_PUBLISHED_RELEASE_AUTHOR.version, dateline: 'FAIRHAVEN, Ga.' },
    })

  })

  it('keeps everything on a stale version, shows their change, and loads it only when asked', async () => {
    await openSheet()
    await retype('My own headline')
    await colleagueRevises('Their headline')
    const post = vi.spyOn(api, 'post')
    await confirmUpdate()

    const prompt = await screen.findByTestId('revise-conflict')
    expect(within(prompt).getByTestId('draft-diff').textContent).toContain('Their headline')
    expect(prompt.textContent).toContain('Nothing has been overwritten')
    expectNoForbiddenControls()
    expect(headline().value).toBe('My own headline')
    expect(updateButton().getAttribute('aria-disabled')).toBe('true')
    expect((await fetchRelease(ID)).headline).toBe('Their headline')
    expect(post).toHaveBeenCalledTimes(1)
    expect(document.activeElement?.textContent).toContain('Someone else updated this release')

    await userEvent.click(within(prompt).getByRole('button', { name: 'Load their version' }))
    await waitFor(() => expect(headline().value).toBe('Their headline'))
    expect(screen.getByTestId('revise-unsent').textContent).toContain('My own headline')
    await retype('Merged headline')
    await confirmUpdate()
    await screen.findByRole('heading', { level: 1, name: 'Merged headline' })
  })

  it('offers nothing to overwrite when the release was withdrawn meanwhile', async () => {
    await openSheet()
    await retype('Too late')
    vi.spyOn(api, 'post').mockRejectedValue(axiosError(409, {
      item: { ...MOCK_PUBLISHED_RELEASE_AUTHOR, state: 'retracted' },
    }))
    await confirmUpdate()
    const prompt = await screen.findByTestId('revise-conflict')
    expect(prompt.textContent).toContain('can no longer be updated')
    expect(within(prompt).queryByRole('button')).toBeNull()
  })

  it.each([
    [503, /paused/],
    [429, /busy/],
    [400, /could not accept/],
  ])('says why a %s was refused and keeps the text', async (status, words) => {
    await openSheet()
    await retype('Kept text')
    vi.spyOn(api, 'post').mockRejectedValue(axiosError(status))
    await confirmUpdate()
    expect((await screen.findByTestId('revise-problem')).textContent).toMatch(words)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(headline().value).toBe('Kept text')
  })

  it('does not claim or repeat an update it cannot confirm', async () => {
    await openSheet()
    await retype('Maybe sent')
    const post = vi.spyOn(api, 'post').mockRejectedValue(axiosError(500))
    await confirmUpdate()
    expect((await screen.findByTestId('revise-problem')).textContent).toBe(IN_DOUBT_TEXT)
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('treats a 500 after the save landed as posted', async () => {
    await openSheet()
    await retype('Landed anyway')
    const real = api.post.bind(api)
    vi.spyOn(api, 'post').mockImplementation(async (url, body, config) => {
      await real(url, body, config)
      throw axiosError(500)
    })
    await confirmUpdate()
    await screen.findByRole('heading', { level: 1, name: 'Landed anyway' })
  })

  it('warns before the tab closes and holds in-app navigation while changes are unsent', async () => {
    const router = createMemoryRouter(
      [{ path: '/press/*', element: <PressChannel /> }],
      { initialEntries: [REVISE] },
    )
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>,
    )
    await screen.findByTestId('revise-panel')
    const leave = () => {
      const event = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(event)
      return event.defaultPrevented
    }
    expect(leave()).toBe(false)
    await retype('Unsent')
    expect(leave()).toBe(true)
    await userEvent.click(screen.getByRole('link', { name: 'Cancel' }))
    expect((await screen.findByTestId('unsaved-guard')).textContent).toContain('have not been posted')
    await userEvent.click(screen.getByRole('button', { name: 'Stay on the sheet' }))
    expect(headline().value).toBe('Unsent')
    // A confirmed update leaves without a prompt.
    await confirmUpdate()
    await waitFor(() => expect(router.state.location.pathname).toBe(PUBLISHED.permalink))
    expect(screen.queryByTestId('unsaved-guard')).toBeNull()
  })
})

describe('after EndEx (the shell write gate)', () => {
  it.each([
    ['the permalink', PUBLISHED.permalink, 'release-paper'],
    ['the wire', '/press', 'release-row'],
    ['a newsroom', '/press/kestrel-county-em', 'release-row'],
  ])('offers no update or new release on %s', async (_where, path, ready) => {
    const get = vi.spyOn(api, 'get')
    mountPress(path, { ended: true })
    await screen.findAllByTestId(ready)
    await waitFor(() => expect(get.mock.calls.some(c => c[0] === '/press/orgs')).toBe(true))
    await new Promise(done => setTimeout(done, 20))
    expect(screen.queryByRole('link', { name: UPDATE_LINK })).toBeNull()
    expect(screen.queryByRole('link', { name: 'New release' })).toBeNull()
  })

  it.each([
    ['the revise address', REVISE],
    ['the new-release address', '/press/compose'],
    ['a draft address', `/press/compose/${MOCK_RETURNED_RELEASE_AUTHOR.id}`],
  ])('says the exercise has ended at %s', async (_where, path) => {
    mountPress(path, { ended: true })
    const state = await screen.findByTestId('composer-state-ended')
    expect(state.textContent).toContain('Releases can no longer be sent or changed.')
    expect(document.body.textContent).not.toContain('not set up to release')
    expect(screen.queryByTestId('release-sheet')).toBeNull()
  })

  it('keeps an open revise sheet and its text, says it cannot be sent, and sends nothing', async () => {
    const { endExercise } = await openSheet()
    await retype('Kept after EndEx')
    const post = vi.spyOn(api, 'post')
    const notice = screen.getByTestId('ended-notice')
    // One activity region: the composer's speaks the sentence, the notice shows it.
    expect(notice.getAttribute('aria-live')).toBeNull()
    expect(notice.textContent).toBe('')
    endExercise()
    expect(notice.textContent).toBe(ENDED_SHEET_TEXT)
    expect(screen.getByTestId('composer-live').textContent).toContain(ENDED_SHEET_TEXT)
    // Text and an icon, not colour alone.
    expect(notice.querySelector('svg')).not.toBeNull()
    expect(headline().value).toBe('Kept after EndEx')
    expect(headline().readOnly).toBe(true)
    expect(headline().disabled).toBe(false)
    expect(updateButton().getAttribute('aria-disabled')).toBe('true')
    await userEvent.click(updateButton())
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(post.mock.calls.filter(c => c[0].startsWith('/press/'))).toEqual([])
    expect(await seriousAxeViolations(document.body)).toEqual([])
  })

  it('sends nothing from a confirm dialog that was open at EndEx', async () => {
    const { endExercise } = await openSheet()
    await retype('Not sent')
    await userEvent.click(updateButton())
    const dialog = await screen.findByRole('dialog')
    const post = vi.spyOn(api, 'post')
    endExercise()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Post update' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(post.mock.calls.filter(c => c[0].startsWith('/press/'))).toEqual([])
  })

  it('words the 403 of a send that raced EndEx', async () => {
    const { endExercise } = await openSheet()
    await retype('Raced')
    let refuse = () => {}
    const held = new Promise<never>((_resolve, reject) => {
      refuse = () => reject(axiosError(403))
    })
    const real = api.post.bind(api)
    vi.spyOn(api, 'post').mockImplementation((url, body, config) => (
      url.endsWith('/revise') ? held : real(url, body, config)
    ))
    await confirmUpdate()
    endExercise()
    refuse()
    expect((await screen.findByTestId('revise-problem')).textContent)
      .toBe(EXERCISE_ENDED_WRITE_MESSAGE)
    expect(headline().value).toBe('Raced')
  })

  it('keeps an open compose sheet, disables Send and writes no autosave', async () => {
    const { endExercise } = mountPress(`/press/compose/${MOCK_RETURNED_RELEASE_AUTHOR.id}`)
    await screen.findByTestId('release-sheet')
    // A save that never answers: on a loaded machine the debounce could otherwise land first.
    const put = vi.spyOn(api, 'put').mockImplementation(() => new Promise<never>(() => {}))
    await retype('Typed just before the end')
    endExercise()
    const sent = put.mock.calls.length
    await new Promise(done => setTimeout(done, 150))
    expect(put.mock.calls).toHaveLength(sent)
    expect(headline().value).toBe('Typed just before the end')
    expect(headline().readOnly).toBe(true)
    expect(screen.getByTestId('ended-notice').textContent).toBe(ENDED_SHEET_TEXT)
    const panel = screen.getByTestId('publish-panel-slot')
    const send = within(panel).getByRole('button', { name: /Publish|Submit|Schedule release/ })
    expect(send.matches(':disabled')).toBe(true)
    const leave = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(leave)
    expect(leave.defaultPrevented).toBe(true)
  })

  it.each([
    ['the scheduled row on the wire', '/press', 'scheduled-row'],
    ['the scheduled preview', MOCK_EMBARGOED_RELEASE_AUTHOR.permalink ?? '', 'scheduled-banner'],
  ])('has no way into the sheet from %s', async (_where, path, ready) => {
    const { endExercise } = mountPress(path)
    const holder = await screen.findByTestId(ready)
    const way = () => within(holder).queryByRole('link', { name: /Open the release sheet/ })
    expect(way()).not.toBeNull()
    endExercise()
    expect(way()).toBeNull()
  })

  it('keeps the returned row on the wire, without the way into the sheet', async () => {
    const { endExercise } = mountPress('/press')
    const row = await screen.findByTestId('returned-row')
    const way = () => within(row).queryByRole('link')
    expect(way()).not.toBeNull()
    endExercise()
    expect(way()).toBeNull()
    expect(row.textContent).toContain(MOCK_RETURNED_RELEASE_AUTHOR.headline)
  })

  it('has no returned-row way into the sheet on the desk', async () => {
    const { endExercise } = mountPress('/press/compose')
    const name = `Returned for revision: ${MOCK_RETURNED_RELEASE_AUTHOR.headline}`
    expect(await screen.findByRole('link', { name })).toBeTruthy()
    endExercise()
    expect(screen.queryByRole('link', { name })).toBeNull()
  })
})

describe('the fold-in cases', () => {
  it('words a 409 at the same version as a hold, not a colleague edit', async () => {
    await openSheet()
    await retype('Held text')
    vi.spyOn(api, 'post').mockRejectedValue(axiosError(409, {
      item: MOCK_PUBLISHED_RELEASE_AUTHOR,
    }))
    await confirmUpdate()
    expect((await screen.findByTestId('revise-problem')).textContent).toBe(HELD_TEXT)
    expect(screen.queryByTestId('revise-conflict')).toBeNull()
    expect(headline().value).toBe('Held text')
  })

  it('keeps the marker time in the open dialog current', async () => {
    const listeners = new Set<() => void>()
    let at = Date.parse(PINNED_ISO)
    setExerciseClock({
      scenarioNow: () => new Date(at),
      subscribe: (listener: () => void) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    })
    await openSheet()
    await retype('Later')
    await userEvent.click(updateButton())
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toMatch(/Updated 10:05/)
    act(() => {
      at += 7 * 60_000
      listeners.forEach(listener => listener())
    })
    expect(dialog.textContent).toMatch(/Updated 10:12/)
  })

  it('announces the update once: the arrival flag leaves the history entry', async () => {
    const router = createMemoryRouter(
      [{ path: '/press/*', element: <PressChannel /> }],
      { initialEntries: [REVISE] },
    )
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>,
    )
    await screen.findByTestId('revise-panel')
    await retype('Announced once')
    await confirmUpdate()
    await waitFor(() => expect(screen.getByTestId('revise-announcer').textContent)
      .toBe('Release updated.'))
    await waitFor(() => expect(router.state.location.state).toBeNull())
    expect(router.state.location.pathname).toBe(PUBLISHED.permalink)
    expect(router.state.historyAction).toBe('REPLACE')
  })

  it('keeps the sheet and its text when a background re-read fails', async () => {
    const { client } = await openSheet()
    await retype('Still here')
    const real = api.get.bind(api)
    vi.spyOn(api, 'get').mockImplementation((url, config) => (
      url === `/press/releases/${ID}` ? Promise.reject(axiosError(500)) : real(url, config)
    ))
    await act(() => client.refetchQueries({ queryKey: ['press', 'ex-1', 'revise', ID] }))
    expect(client.getQueryState(['press', 'ex-1', 'revise', ID])?.status).toBe('error')
    expect(headline().value).toBe('Still here')
    expect(screen.queryByTestId('composer-state-error')).toBeNull()
  }, 15_000)

  it('sends one update however often "Post update" is pressed', async () => {
    await openSheet()
    await retype('Once only')
    let settle = () => {}
    const held = new Promise<void>(done => { settle = done })
    const real = api.post.bind(api)
    const post = vi.spyOn(api, 'post').mockImplementation((url, body, config) => (
      url.endsWith('/revise') ? held.then(() => real(url, body, config)) : real(url, body, config)
    ))
    await userEvent.click(updateButton())
    const dialog = await screen.findByRole('dialog')
    const confirm = within(dialog).getByRole('button', { name: 'Post update' })
    await userEvent.dblClick(confirm)
    await userEvent.click(confirm)
    expect(post.mock.calls.filter(c => c[0].endsWith('/revise'))).toHaveLength(1)
    settle()
    await screen.findByRole('heading', { level: 1, name: 'Once only' })
    expect(post.mock.calls.filter(c => c[0].endsWith('/revise'))).toHaveLength(1)
  })
})

describe('previous versions', () => {
  it('shows the public the marker only', async () => {
    setPressMockScenario('noOrgs')
    mountPress(MOCK_HARBOR_RELEASE_CONTENT.permalink)
    await screen.findByTestId('revision-marker')
    expect(screen.queryByRole('button', { name: 'Previous versions' })).toBeNull()
    expect(screen.queryByTestId('release-version')).toBeNull()
  })

  it('says so when the author view is a 404, for the list', async () => {
    // The Harbor public release has a marker and, on the mock, no author copy.
    mountPress(MOCK_HARBOR_RELEASE_CONTENT.permalink)
    const toggle = await screen.findByRole('button', { name: 'Previous versions' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    await userEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(await screen.findByText(VERSIONS_UNAVAILABLE, { selector: 'p' })).toBeTruthy()
    expect(screen.queryByTestId('release-version')).toBeNull()
  })

  /** Posts one revision through the UI, then opens "Previous versions". */
  async function reviseAndOpenVersions() {
    await openSheet()
    await retype('County opens three emergency shelters')
    await userEvent.type(
      screen.getByRole('textbox', { name: 'Note to readers (optional)' }), 'Third shelter',
    )
    await confirmUpdate()
    await userEvent.click(await screen.findByRole('button', { name: 'Previous versions' }))
    return screen.findAllByTestId('release-version')
  }

  const ENTRY = /^Before the update of .*10:05\s?AM by Dana Whitfield$/

  it('lets a member open the wording an update replaced', async () => {
    const versions = await reviseAndOpenVersions()
    expect(versions).toHaveLength(1)
    expect(versions[0]?.textContent).toContain('Third shelter')
    expect(document.body.textContent).not.toMatch(/written by/i)
    const entry = screen.getByRole('button', { name: ENTRY })
    expect(screen.queryByTestId('version-wording')).toBeNull()
    await userEvent.click(entry)
    const wording = await screen.findByTestId('version-wording')
    expect(entry.getAttribute('aria-expanded')).toBe('true')
    expect(within(wording).getByRole('heading', { name: PUBLISHED.headline })).toBeTruthy()
    expect(wording.textContent).toContain('two shelters')
    expect(wording.textContent).toContain('shelter-locations.pdf')
    expect(wording.textContent).toContain('Media contact: Dana Whitfield')
    // Read-only: nothing to edit, restore or withdraw.
    expect(within(wording).queryByRole('textbox')).toBeNull()
    expect(within(wording).queryByRole('button')).toBeNull()
    expectNoForbiddenControls()
    expect(await seriousAxeViolations(document.body)).toEqual([])
  })

  it('keeps one activity region on the release page, with a version open', async () => {
    await reviseAndOpenVersions()
    await userEvent.click(screen.getByRole('button', { name: ENTRY }))
    await screen.findByTestId('version-wording')
    const regions = document.querySelectorAll('[aria-live], [role="status"], [role="alert"]')
    expect(Array.from(regions, node => node.getAttribute('data-testid')))
      .toEqual(['revise-announcer'])
  })

  const regionIds = () => Array.from(
    document.querySelectorAll('[aria-live], [role="status"], [role="alert"]'),
    node => node.getAttribute('data-testid'),
  )

  it.each([
    ['the list', (url: string) => url === `/press/releases/${ID}`],
    ['a version', (url: string) => url.includes('/revisions/')],
  ])('adds no region while %s is pending, or after it fails', async (what, matches) => {
    await reviseAndOpenVersions()
    const real = api.get.bind(api)
    let fail = () => {}
    const held = new Promise<never>((_resolve, reject) => {
      fail = () => reject(axiosError(404))
    })
    vi.spyOn(api, 'get').mockImplementation((url, config) => (
      matches(url) ? held : real(url, config)
    ))
    const pending = what === 'the list' ? 'Opening earlier versions' : 'Opening that version'
    if (what === 'the list') {
      // A fresh visit, so the list is read again.
      cleanup()
      mountPress(PUBLISHED.permalink)
      await userEvent.click(await screen.findByRole('button', { name: 'Previous versions' }))
    } else {
      await userEvent.click(screen.getByRole('button', { name: ENTRY }))
    }
    expect(await screen.findByText(pending)).toBeTruthy()
    expect(regionIds()).toEqual(['revise-announcer'])
    await act(async () => fail())
    const gone = what === 'the list' ? VERSIONS_UNAVAILABLE : VERSION_UNAVAILABLE
    expect(await screen.findByText(gone, { selector: 'p' })).toBeTruthy()
    expect(regionIds()).toEqual(['revise-announcer'])
  })

  it('holds "Release updated." before a desk sentence may replace it', async () => {
    const sinks: DeskSink[] = []
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <DeskSinkContext.Provider
          value={next => { if (typeof next !== 'function' && next !== null) sinks.push(next) }}
        >
          <MemoryRouter
            initialEntries={[{ pathname: PUBLISHED.permalink, state: RELEASE_UPDATED_STATE }]}
          >
            <ReleaseOwnerTools item={PUBLISHED} />
          </MemoryRouter>
        </DeskSinkContext.Provider>
      </QueryClientProvider>,
    )
    const region = screen.getByTestId('revise-announcer')
    await waitFor(() => expect(region.textContent).toBe('Release updated.'))
    act(() => sinks[0]?.announce('1 new release to approve'))
    expect(region.textContent).toBe('Release updated.')
    await waitFor(() => expect(region.textContent).toBe('1 new release to approve'), {
      timeout: HOLD_MS + 2_000,
    })
  }, 15_000)

  it('shows a version that is a 404 as not available', async () => {
    await reviseAndOpenVersions()
    const real = api.get.bind(api)
    vi.spyOn(api, 'get').mockImplementation((url, config) => (
      url.includes('/revisions/') ? Promise.reject(axiosError(404)) : real(url, config)
    ))
    await userEvent.click(screen.getByRole('button', { name: ENTRY }))
    expect(await screen.findByText(VERSION_UNAVAILABLE, { selector: 'p' })).toBeTruthy()
    expect(screen.queryByTestId('version-wording')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    await waitFor(() => expect(screen.getByTestId('revise-announcer').textContent)
      .toContain(VERSION_UNAVAILABLE), { timeout: HOLD_MS + 2_000 })
  })

  it('calls an unnamed reviser "the newsroom" and sanitizes the earlier body', async () => {
    const revision = {
      number: 1,
      kind: 'update' as const,
      scenarioTime: '2026-12-02T13:05:00-06:00',
      note: null,
      revisedBy: null,
    }
    const real = api.get.bind(api)
    const answer = (data: unknown) => Promise.resolve(
      { data, status: 200, statusText: 'OK', headers: {}, config: {} },
    )
    const harbor = MOCK_HARBOR_RELEASE_CONTENT.id
    vi.spyOn(api, 'get').mockImplementation((url, config) => {
      if (url === `/press/releases/${harbor}`) {
        return answer({ ...MOCK_PUBLISHED_RELEASE_AUTHOR, id: harbor, revisions: [revision] })
      }
      if (url === `/press/releases/${harbor}/revisions/1`) {
        return answer({
          ...revision,
          headline: 'Dock Road closed',
          bodyHtml: '<p onclick="steal()">Road closed.</p><script>steal()</script>'
            + '<img src="x" onerror="steal()"><a href="javascript:steal()">more</a>',
          contact: null,
          document: null,
        })
      }
      return real(url, config)
    })
    mountPress(MOCK_HARBOR_RELEASE_CONTENT.permalink)
    await userEvent.click(await screen.findByRole('button', { name: 'Previous versions' }))
    await userEvent.click(await screen.findByRole('button', { name: /by the newsroom$/ }))
    const wording = await screen.findByTestId('version-wording')
    expect(wording.textContent).toContain('Road closed.')
    expect(wording.innerHTML).not.toMatch(/script|onclick|onerror|javascript:|steal/i)
  })
})

describe('accessibility', () => {
  it('is axe clean on the sheet, the dialog and the conflict prompt', async () => {
    await openSheet()
    await retype('Changed')
    expect(await seriousAxeViolations(document.body)).toEqual([])
    await userEvent.click(updateButton())
    await screen.findByRole('dialog')
    expect(await seriousAxeViolations(document.body)).toEqual([])
    await userEvent.keyboard('{Escape}')
    await colleagueRevises('Their headline')
    await confirmUpdate()
    await screen.findByTestId('revise-conflict')
    expect(await seriousAxeViolations(document.body)).toEqual([])
  })

  it('is axe clean on the release page with the versions open', async () => {
    const { container } = mountPress(MOCK_HARBOR_RELEASE_CONTENT.permalink)
    await userEvent.click(await screen.findByRole('button', { name: 'Previous versions' }))
    await screen.findByText(VERSIONS_UNAVAILABLE, { selector: 'p' })
    expect(await seriousAxeViolations(container)).toEqual([])
  })

  it('keeps every control at 44px, from skin variables, and free of the staff theme', () => {
    const css = readFileSync(resolve(__dirname, 'revise.module.css'), 'utf8')
    const rule = /\.primary,\s*\.secondary,\s*\.entry \{([^}]*)\}/.exec(css)?.[1] ?? ''
    expect(rule).toContain('min-height: 44px')
    expect(css).toContain('--pulse-skin-')
  })
})
