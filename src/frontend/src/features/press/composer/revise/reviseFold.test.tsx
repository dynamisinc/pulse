/**
 * Story 11 cold review folds: what a conflict lists, the leave guard, EndEx with a confirm
 * open, and the guards around revising. The real channel, hooks and press mock adapters run.
 */
import { describe, expect, it, vi } from 'vitest'
import { useState, type ReactNode } from 'react'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import * as tokenStore from '@/core/auth/tokenStore'
import { api } from '@/core/services/api'
import { axiosError } from '@/features/channels/data/dataTestUtils'
import {
  EXERCISE_ENDED_WRITE_MESSAGE,
  ExerciseEndedProvider,
} from '@/features/participant-shell/writeGate'
import {
  MOCK_EMBARGOED_RELEASE_AUTHOR,
  MOCK_KESTREL_ORG,
  MOCK_PUBLISHED_RELEASE_AUTHOR,
  MOCK_PUBLISHED_RELEASE_CONTENT,
  MOCK_RETURNED_RELEASE_AUTHOR,
} from '../../mocks'
import { MOCK_HARBOR_RELEASE_CONTENT } from '../../mocks/publicFixtures'
import { fetchRelease, pressReleaseKey } from '../../data'
import { PressChannel } from '../../PressChannel'
import { installReadHarness, mountPress } from '../../testing/readHarness'
import { ENDED_SHEET_TEXT } from '../sheet/endedText'
import { IDENTITY_CHANGED_NOTE } from '../sheet/identityNote'
import { attachedAltOf, fieldsFromRelease, toWriteRequest } from '../sheet/draftModel'
import { reviseRelease } from './reviseApi'
import { revisePath } from './revisePath'
import { IN_DOUBT_TEXT, NOT_OVERWRITTEN_TEXT } from './reviseText'

vi.mock('@/core/exerciseContext', () => {
  const scope = { exerciseId: 'ex-1', timeZone: 'America/Chicago' }
  return { useExerciseContext: () => scope, useOptionalExerciseContext: () => scope }
})
vi.mock('@/core/auth/session', async importOriginal => ({
  ...await importOriginal<typeof import('@/core/auth/session')>(),
  useOptionalSession: () => ({ accountId: 'acct-1', isReadOnly: false }),
  useSession: () => ({ accountId: 'acct-1', isReadOnly: false }),
}))

// The mock upload never finishes in jsdom; this one resolves when the test says so.
const upload = vi.hoisted(() => ({ gate: Promise.resolve() }))
vi.mock('@/core/media', async importOriginal => ({
  ...await importOriginal<typeof import('@/core/media')>(),
  useMediaUpload: () => ({
    start: () => upload.gate.then(() => ({
      id: 'media-9', kind: 'image', url: '/mock-media/x.jpg', width: 400, height: 300,
    })),
    state: 'idle',
    progress: 0,
    cancel: () => {},
  }),
}))

installReadHarness()

const ID = MOCK_PUBLISHED_RELEASE_CONTENT.id
const REVISE = revisePath(ID)
const DRAFT = `/press/compose/${MOCK_RETURNED_RELEASE_AUTHOR.id}`

const headline = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Headline' })
const noteBox = () => screen.getByRole<HTMLTextAreaElement>(
  'textbox', { name: 'Note to readers (optional)' },
)
const live = () => screen.getByTestId('composer-live').textContent?.trim()
const png = () => new File([new Uint8Array(900)], 'm.png', { type: 'image/png' })

async function openSheet() {
  const result = mountPress(REVISE)
  await screen.findByTestId('revise-panel')
  return result
}

async function retype(text: string) {
  await userEvent.clear(headline())
  await userEvent.type(headline(), text)
}

async function confirmUpdate() {
  await userEvent.click(screen.getByRole('button', { name: 'Update release' }))
  const dialog = await screen.findByRole('dialog')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Post update' }))
}

/** A colleague updates the release while the sheet is open. */
async function colleagueRevises(over: { headline?: string, bodyHtml?: (html: string) => string }) {
  const current = await fetchRelease(ID)
  const mine = fieldsFromRelease(current, MOCK_KESTREL_ORG)
  const fields = {
    ...mine,
    headline: over.headline ?? mine.headline,
    bodyHtml: over.bodyHtml?.(mine.bodyHtml) ?? mine.bodyHtml,
  }
  await reviseRelease(ID, {
    note: 'Colleague change',
    fields: toWriteRequest(fields, MOCK_KESTREL_ORG, current.version, attachedAltOf(current)),
  })
}

async function loadTheirs() {
  const prompt = await screen.findByTestId('revise-conflict')
  await userEvent.click(within(prompt).getByRole('button', { name: 'Load their version' }))
  return screen.findByTestId('revise-unsent')
}

describe('what a conflict lists', () => {
  it('lists only my contact change when they changed the headline', async () => {
    await openSheet()
    await userEvent.click(screen.getByRole('button', { name: 'Edit contact' }))
    const phone = screen.getByRole('textbox', { name: 'Contact phone' })
    await userEvent.clear(phone)
    await userEvent.type(phone, '555-0199')
    await colleagueRevises({ headline: 'Their headline' })
    await confirmUpdate()
    const theirs = within(await screen.findByTestId('revise-conflict')).getByTestId('draft-diff')
    expect(theirs.textContent).toContain('Headline changed')
    expect(theirs.textContent).not.toContain('Contact phone changed')
    const unsent = await loadTheirs()
    expect(unsent.textContent).toContain('Contact phone changed')
    expect(unsent.textContent).toContain('555-0199')
    expect(unsent.textContent).not.toContain('Headline changed')
    expect(unsent.textContent).not.toContain('Their headline')
    expect(within(unsent).getAllByTestId('diff-change')).toHaveLength(1)
  })

  it('lists only the body as theirs and only the headline as mine', async () => {
    await openSheet()
    await retype('My headline')
    await colleagueRevises({ bodyHtml: html => `${html}<p>Their new paragraph.</p>` })
    await confirmUpdate()
    const theirs = within(await screen.findByTestId('revise-conflict')).getByTestId('draft-diff')
    expect(theirs.textContent).toContain('Body changed')
    expect(theirs.textContent).not.toContain('Headline changed')
    // Nothing under the conflict's h3 outranks it.
    expect(within(theirs).getByRole('heading', { level: 4, name: 'Their changes' })).toBeTruthy()
    expect(within(theirs).queryByRole('heading', { level: 2 })).toBeNull()
    const unsent = await loadTheirs()
    expect(unsent.textContent).toContain('Headline changed')
    expect(unsent.textContent).not.toContain('Body changed')
    expect(unsent.textContent).not.toContain('Their new paragraph')
  })

  it('keeps the first unsent list through a second conflict', async () => {
    await openSheet()
    await userEvent.click(screen.getByRole('button', { name: 'Edit contact' }))
    const phone = screen.getByRole('textbox', { name: 'Contact phone' })
    await userEvent.clear(phone)
    await userEvent.type(phone, '555-0199')
    // A field the author never touches: round 2 must not list it as theirs to re-apply.
    await colleagueRevises({
      headline: 'First colleague headline',
      bodyHtml: html => `${html}<p>Colleague paragraph</p>`,
    })
    await confirmUpdate()
    await loadTheirs()
    await retype('My second headline')
    await colleagueRevises({ headline: 'Second colleague headline' })
    await confirmUpdate()
    await loadTheirs()
    await waitFor(() => expect(headline().value).toBe('Second colleague headline'))
    const unsent = screen.getByTestId('revise-unsent')
    const [earlier, latest, ...more] = within(unsent).getAllByTestId('draft-diff')
    expect(more).toEqual([])
    expect(earlier?.textContent).toContain('Your earlier changes that were not sent')
    expect(earlier?.textContent).toContain('555-0199')
    expect(earlier?.textContent).not.toContain('Headline changed')
    expect(latest?.textContent).toContain('My second headline')
    expect(latest?.textContent).not.toContain('Contact phone changed')
    expect(latest?.textContent).not.toContain('Body changed')
    expect(latest?.textContent).not.toContain('Colleague paragraph')
  }, 15_000)

  it('calls an earlier list "earlier" when the latest round had nothing in it', async () => {
    await openSheet()
    await userEvent.click(screen.getByRole('button', { name: 'Edit contact' }))
    const phone = screen.getByRole('textbox', { name: 'Contact phone' })
    await userEvent.clear(phone)
    await userEvent.type(phone, '555-0199')
    await colleagueRevises({ headline: 'First colleague headline' })
    await confirmUpdate()
    await loadTheirs()
    await retype('Briefly mine')
    await colleagueRevises({ headline: 'Second colleague headline' })
    await confirmUpdate()
    await screen.findByTestId('revise-conflict')
    // Undone before loading theirs: this round leaves nothing to list.
    await retype('First colleague headline')
    await loadTheirs()
    await waitFor(() => expect(headline().value).toBe('Second colleague headline'))
    const unsent = within(screen.getByTestId('revise-unsent'))
    expect(unsent.getAllByTestId('draft-diff')).toHaveLength(1)
    expect(unsent.getByRole('heading', { name: 'Your earlier changes that were not sent' }))
      .toBeTruthy()
    expect(unsent.queryByRole('heading', { name: 'Your changes that were not sent' })).toBeNull()
  }, 15_000)

  it('lists an unsent image and its description when nothing else changed', async () => {
    await openSheet()
    await userEvent.upload(screen.getByTestId('image-input'), png())
    await userEvent.type(
      await screen.findByRole('textbox', { name: 'Description of image 1' }), 'A map',
    )
    await colleagueRevises({ headline: 'Their headline' })
    await confirmUpdate()
    const unsent = await loadTheirs()
    expect(unsent.textContent).toContain('Image added: \u201cA map\u201d')
    expect(unsent.textContent).not.toMatch(/nothing has changed|had not changed|saved again/i)
  })

  it('says so when only their formatting differs', async () => {
    await openSheet()
    await retype('My own headline')
    await colleagueRevises({
      bodyHtml: html => html.replace('two shelters', '<strong>two shelters</strong>'),
    })
    await confirmUpdate()
    const prompt = await screen.findByTestId('revise-conflict')
    expect(prompt.textContent).toContain('Formatting or links changed.')
    expect(prompt.textContent).not.toContain('Nothing has changed')
  })

  it('announces only that nothing was overwritten, and moves focus to the heading', async () => {
    await openSheet()
    await retype('My own headline')
    await colleagueRevises({ headline: 'Their headline' })
    await confirmUpdate()
    await screen.findByTestId('revise-conflict')
    expect(live()).toBe(NOT_OVERWRITTEN_TEXT)
    expect(document.activeElement?.textContent).toContain('Someone else updated this release')
    await loadTheirs()
    await waitFor(() => expect(live()).toBe(NOT_OVERWRITTEN_TEXT))
  })
})

describe('guards around revising', () => {
  it('sends nothing once the page identity changed', async () => {
    await openSheet()
    await retype('Not mine to send')
    const post = vi.spyOn(api, 'post')
    vi.spyOn(tokenStore, 'isPageIdentityCurrent').mockReturnValue(false)
    await confirmUpdate()
    expect((await screen.findByTestId('revise-problem')).textContent).toBe(IDENTITY_CHANGED_NOTE)
    expect(post.mock.calls.filter(c => c[0].startsWith('/press/'))).toEqual([])
  })

  it('re-reads after a 408 instead of calling it refused', async () => {
    await openSheet()
    await retype('Timed out')
    vi.spyOn(api, 'post').mockRejectedValue(axiosError(408))
    const get = vi.spyOn(api, 'get')
    await confirmUpdate()
    expect((await screen.findByTestId('revise-problem')).textContent).toBe(IN_DOUBT_TEXT)
    expect(get.mock.calls.some(c => c[0] === `/press/releases/${ID}`)).toBe(true)
  })

  it('has no sheet for a retracted release', async () => {
    const real = api.get.bind(api)
    vi.spyOn(api, 'get').mockImplementation((url, config) => (
      url === `/press/releases/${ID}`
        ? Promise.resolve({
          data: { ...MOCK_PUBLISHED_RELEASE_AUTHOR, state: 'retracted' },
          status: 200, statusText: 'OK', headers: {}, config: {},
        })
        : real(url, config)
    ))
    mountPress(REVISE)
    expect(await screen.findByTestId('composer-state-notFound')).toBeTruthy()
    expect(screen.queryByTestId('release-sheet')).toBeNull()
  })

  it('writes the updated release to the cache', async () => {
    const { client } = await openSheet()
    await retype('Cached headline')
    const write = vi.spyOn(client, 'setQueryData')
    await confirmUpdate()
    await screen.findByRole('heading', { level: 1, name: 'Cached headline' })
    expect(write).toHaveBeenCalledWith(
      pressReleaseKey('ex-1', ID), expect.objectContaining({ headline: 'Cached headline' }),
    )
  })

  it('makes the note read-only at EndEx', async () => {
    const { endExercise } = await openSheet()
    expect(noteBox().readOnly).toBe(false)
    endExercise()
    expect(noteBox().readOnly).toBe(true)
  })

  it('takes no image from an upload that finishes after EndEx', async () => {
    let finish = () => {}
    upload.gate = new Promise<void>(done => { finish = done })
    const { endExercise } = await openSheet()
    await userEvent.upload(screen.getByTestId('image-input'), png())
    endExercise()
    await act(async () => finish())
    expect(screen.queryByRole('textbox', { name: 'Description of image 1' })).toBeNull()
    upload.gate = Promise.resolve()
  })

  it('denies "Previous versions" to another org on a release that has a marker', async () => {
    const real = api.get.bind(api)
    const get = vi.spyOn(api, 'get').mockImplementation(async (url, config) => {
      const response = await real(url, config)
      // An officer of the other org only.
      return url === '/press/orgs' ? { ...response, data: [MOCK_KESTREL_ORG] } : response
    })
    mountPress(MOCK_HARBOR_RELEASE_CONTENT.permalink)
    await screen.findByTestId('revision-marker')
    await waitFor(() => expect(get.mock.calls.some(c => c[0] === '/press/orgs')).toBe(true))
    await act(() => new Promise<void>(done => setTimeout(done, 30)))
    expect(screen.queryByRole('button', { name: 'Previous versions' })).toBeNull()
  })
})

/** The channel under a DATA router (the in-app guard needs one), with an EndEx switch. */
function mountRouted(path: string) {
  let flip: (ended: boolean) => void = () => {}
  function Gate({ children }: { readonly children: ReactNode }) {
    const [ended, setEnded] = useState(false)
    flip = setEnded
    return <ExerciseEndedProvider ended={ended}>{children}</ExerciseEndedProvider>
  }
  const router = createMemoryRouter(
    [{ path: '/press/*', element: <Gate><PressChannel /></Gate> }],
    { initialEntries: [path] },
  )
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>,
  )
  return {
    endExercise: () => act(() => flip(true)),
    leave: () => act(async () => { await router.navigate('/press') }),
  }
}

describe('leaving the sheet', () => {
  it('holds navigation for a note alone', async () => {
    const { leave } = mountRouted(REVISE)
    await screen.findByTestId('revise-panel')
    await userEvent.type(noteBox(), 'Only a note')
    await leave()
    expect((await screen.findByTestId('unsaved-guard')).textContent).toContain('not been posted')
  })

  it('after EndEx, speaks of unsaved changes and not of an image', async () => {
    const { leave, endExercise } = mountRouted(DRAFT)
    await screen.findByTestId('release-sheet')
    vi.spyOn(api, 'put').mockImplementation(() => new Promise<never>(() => {}))
    await retype('Typed just before the end')
    endExercise()
    await leave()
    const guard = await screen.findByTestId('unsaved-guard')
    expect(guard.textContent).toContain('Your latest changes have not been saved.')
    expect(guard.textContent).not.toContain('image')
  })
})

const VERB = /\/(publish|schedule|unschedule)$/
const PRIMARY = /^(Publish to the wire|Submit for approval|Schedule release)$/
const panel = () => within(screen.getByTestId('publish-panel'))
const primary = () => panel().getByRole('button', { name: PRIMARY })
const confirmButton = () => {
  const [first] = within(screen.getByRole('dialog')).getAllByRole('button')
  if (first === undefined) throw new Error('no confirm button')
  return first
}

describe('a publish confirm open at EndEx', () => {
  const openers = {
    publish: async () => { await userEvent.click(primary()) },
    schedule: async () => {
      await userEvent.click(panel().getByRole('radio', { name: /Embargo until/ }))
      await userEvent.click(primary())
    },
    unschedule: async () => {
      await userEvent.click(panel().getByRole('button', { name: 'Cancel embargo' }))
    },
  }

  it.each([
    ['publish' as const, DRAFT],
    ['schedule' as const, DRAFT],
    ['unschedule' as const, `/press/compose/${MOCK_EMBARGOED_RELEASE_AUTHOR.id}`],
  ])('sends no %s, closes, says so and focuses the notice', async (kind, path) => {
    const { endExercise } = mountPress(path)
    await screen.findByTestId('publish-panel')
    await openers[kind]()
    await screen.findByRole('dialog')
    const post = vi.spyOn(api, 'post')
    endExercise()
    await userEvent.click(confirmButton())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(post.mock.calls.filter(c => VERB.test(c[0]))).toEqual([])
    // Said once: by focus reaching the note, not by the live region as well.
    expect(live()).not.toContain(ENDED_SHEET_TEXT)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('note')))
    expect(screen.queryByTestId('publish-problem')).toBeNull()
  })

  it('words a 403 that raced EndEx as the exercise having ended', async () => {
    const { endExercise } = mountPress(DRAFT)
    await screen.findByTestId('publish-panel')
    let refuse = () => {}
    const held = new Promise<never>((_resolve, reject) => {
      refuse = () => reject(axiosError(403))
    })
    const real = api.post.bind(api)
    const post = vi.spyOn(api, 'post').mockImplementation((url, body, config) => (
      VERB.test(url) ? held : real(url, body, config)
    ))
    await userEvent.click(primary())
    await screen.findByRole('dialog')
    await userEvent.click(confirmButton())
    await waitFor(() => expect(post.mock.calls.some(c => VERB.test(c[0]))).toBe(true))
    endExercise()
    await act(async () => refuse())
    expect((await screen.findByTestId('publish-problem')).textContent)
      .toBe(EXERCISE_ENDED_WRITE_MESSAGE)
  })

  it('says it has ended when focus is in a shell dialog, not the release confirm', async () => {
    const shell = document.createElement('div')
    shell.setAttribute('role', 'dialog')
    shell.innerHTML = '<button type="button">Paused</button>'
    document.body.append(shell)
    try {
      const { endExercise } = mountPress(DRAFT)
      await screen.findByTestId('publish-panel')
      shell.querySelector('button')?.focus()
      endExercise()
      await waitFor(() => expect(live()).toContain(ENDED_SHEET_TEXT))
    } finally {
      shell.remove()
    }
  })

  it('moves focus to the notice when EndEx lands inside the panel', async () => {
    const { endExercise } = mountPress(DRAFT)
    await screen.findByTestId('publish-panel')
    primary().focus()
    expect(document.activeElement).toBe(primary())
    endExercise()
    const notice = screen.getByRole('note')
    expect(notice).toBe(screen.getByTestId('ended-notice'))
    expect(document.activeElement).toBe(notice)
    // The focused notice says it: the live region does not say it again.
    expect(live()).not.toContain(ENDED_SHEET_TEXT)
  })
})
