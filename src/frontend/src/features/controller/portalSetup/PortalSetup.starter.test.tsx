/**
 * Portal setup, the starter stories (exercise-portal story 21): the first press, a repeat, the
 * 409 `detail`, the 401/403 words, a generic failure, offline, the busy state, the live region and
 * the content re-read. Runs
 * against the in-memory mock.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { onlineManager } from '@tanstack/react-query'
import { api } from '@/core/services/api'
import { seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import { contentKeys } from '../content/useContentData'
import { renderRunSheet } from '../runSheet/runSheetTestHarness'
import { PortalSetup } from './PortalSetup'
import { resetPortalSetupMock } from './portalSetupMock'

vi.mock('@/core/config/offeredFeatures', async () =>
  (await import('@/test/offeredFeatures')).offeredFeaturesMock())

const access = vi.hoisted(() => ({ canAdd: true }))
vi.mock('../access', async importOriginal => ({
  ...(await importOriginal<object>()),
  useCanWriteChannelContent: () => access.canAdd,
}))

beforeEach(() => {
  access.canAdd = true
  resetPortalSetupMock()
})
afterEach(() => {
  vi.restoreAllMocks()
  onlineManager.setOnline(true)
})

const SEED = '/portal/filler/seed'
const GENERIC = 'The starter stories could not be added. Try again.'
const ADDED = 'Added 14 stories: 4 published now, 10 scheduled.'
const SKIPPED = 'No new stories: all 14 were added before. Removed stories are not restored.'

const refusal = (status: number, data: unknown) => Object.assign(new Error(String(status)), {
  isAxiosError: true,
  response: { status, data },
})

const button = () => screen.getByTestId('starter-add')
const result = () => screen.getByTestId('starter-result')
const says = (text: string) => waitFor(() => expect(result().textContent?.trim()).toBe(text))

async function open() {
  const view = renderRunSheet(<PortalSetup />)
  await screen.findByRole('textbox', { name: /^City/ })
  return view
}

describe('starter stories', () => {
  it('offers no button to a planner once the exercise is staged, and says who can add them', async () => {
    access.canAdd = false
    await open()
    expect(screen.queryByTestId('starter-add')).toBeNull()
    expect(screen.getByTestId('starter-view-only')).toHaveTextContent(/until the exercise is staged/)
  })

  it('says what the first press added, in a polite live region that was already there', async () => {
    const post = vi.spyOn(api, 'post')
    await open()
    expect(screen.getByRole('region', { name: 'Starter stories' })).toContainElement(button())
    expect(button()).toHaveAccessibleDescription(/Safe to press again/)
    expect(button()).toHaveAccessibleDescription(
      /If News is on, participants see the published ones straight away/,
    )
    expect(button()).toHaveAccessibleDescription(/Removed stories are not restored/)
    // Seed near go-live (PO, 2026-12-26): the advice is part of the button's description.
    expect(button()).toHaveAccessibleDescription(
      new RegExp(
        'Add them shortly before StartEx: any story whose time has already passed appears at '
        + 'once when the exercise starts, instead of one an hour\\.',
      ),
    )
    const region = result()
    expect(region).toHaveAttribute('role', 'status')
    expect(region).toBeEmptyDOMElement()

    fireEvent.click(button())
    await says(ADDED)
    expect(result()).toBe(region)
    expect(post).toHaveBeenCalledTimes(1)
    expect(post.mock.calls[0]?.[0]).toBe(SEED)
    expect(post.mock.calls[0]?.[1]).toBeUndefined()
    expect(button()).toBeEnabled()
  })

  it('says a second press skipped everything', async () => {
    await open()
    fireEvent.click(button())
    await says(ADDED)
    fireEvent.click(button())
    await says(SKIPPED)
  })

  it.each([
    [{ created: 2, skipped: 12, published: 0, scheduled: 2 }, 'Added 2, skipped 12.'],
    [{ created: 0, skipped: 0, published: 0, scheduled: 0 }, 'No stories were added.'],
    [
      { created: 1, skipped: 0, published: 1, scheduled: 0 },
      'Added 1 story: 1 published now, 0 scheduled.',
    ],
    [{ created: -1, skipped: 0, published: 0, scheduled: 0 }, GENERIC],
    [{ created: 1.5, skipped: 0, published: 0, scheduled: 0 }, GENERIC],
  ])('words the answer %o', async (data, text) => {
    vi.spyOn(api, 'post').mockResolvedValueOnce({ data })
    await open()
    fireEvent.click(button())
    await says(text)
  })

  it('shows the server\'s detail for a 409', async () => {
    const detail = 'This exercise has no news outlet. Add one, then try again.'
    vi.spyOn(api, 'post').mockRejectedValueOnce(refusal(409, { detail }))
    await open()
    fireEvent.click(button())
    await says(detail)
    expect(result().querySelector('svg')).not.toBeNull()
    expect(button()).toBeEnabled()
  })

  it.each([
    [401, 'Your staff session has ended. Sign in again.'],
    [403, 'Your role cannot make this change.'],
  ])('says why for a %i, not to try again', async (status, text) => {
    vi.spyOn(api, 'post').mockRejectedValueOnce(refusal(status, { detail: 'server words' }))
    await open()
    fireEvent.click(button())
    await says(text)
  })

  it.each([
    ['a 400', refusal(400, { detail: 'x' })],
    ['a server error', refusal(500, { detail: 'stack trace' })],
    ['a 409 with no detail', refusal(409, {})],
    ['a network failure', new Error('offline')],
  ])('shows a retry message for %s, and a retry works', async (_name, failure) => {
    vi.spyOn(api, 'post').mockRejectedValueOnce(failure)
    await open()
    fireEvent.click(button())
    await says(GENERIC)
    fireEvent.click(button())
    await says(ADDED)
  })

  it('does not report success for an answer of the wrong shape', async () => {
    vi.spyOn(api, 'post').mockResolvedValueOnce({ data: { created: 14 } })
    await open()
    fireEvent.click(button())
    await says(GENERIC)
  })

  it('fails fast with the retry message when offline', async () => {
    const post = vi.spyOn(api, 'post').mockRejectedValueOnce(new Error('offline'))
    await open()
    onlineManager.setOnline(false)
    fireEvent.click(button())
    await says(GENERIC)
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('is disabled and busy while running, sends once, and gives focus back', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>(resolve => { release = resolve })
    const real = api.post.bind(api)
    const post = vi.spyOn(api, 'post').mockImplementationOnce(async (...args) => {
      await gate
      return real(...args)
    })
    await open()
    button().focus()
    // Two presses before any re-render could disable the button.
    fireEvent.click(button())
    fireEvent.click(button())
    await waitFor(() => expect(button()).toBeDisabled())
    expect(button()).toHaveTextContent('Adding stories…')
    expect(result()).toHaveTextContent('Adding stories…')
    fireEvent.click(button())
    expect(post).toHaveBeenCalledTimes(1)
    // Browsers drop focus from a disabled button. jsdom keeps it, and `blur()` on a disabled
    // button does nothing there, so move focus away through another element.
    const elsewhere = document.body.appendChild(document.createElement('button'))
    elsewhere.focus()
    elsewhere.blur()
    elsewhere.remove()
    expect(document.body).toHaveFocus()
    release()
    await says(ADDED)
    expect(button()).toHaveTextContent('Add starter stories')
    expect(button()).toHaveFocus()
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('marks this exercise\'s content lists stale afterwards', async () => {
    const view = await open()
    const invalidate = vi.spyOn(view.queryClient, 'invalidateQueries')
    fireEvent.click(button())
    await says(ADDED)
    expect(invalidate).toHaveBeenCalledWith({ queryKey: contentKeys.all('ex-mock-0001') })
  })

  it('marks the content lists stale after a failure too', async () => {
    vi.spyOn(api, 'post').mockRejectedValueOnce(refusal(500, {}))
    const view = await open()
    const invalidate = vi.spyOn(view.queryClient, 'invalidateQueries')
    fireEvent.click(button())
    await says(GENERIC)
    expect(invalidate).toHaveBeenCalledWith({ queryKey: contentKeys.all('ex-mock-0001') })
  })

  it('has no serious axe violation, before and after a press', async () => {
    const view = await open()
    expect(await seriousAxeViolations(view.container)).toEqual([])
    fireEvent.click(button())
    await says(ADDED)
    expect(await seriousAxeViolations(view.container)).toEqual([])
  })
})
