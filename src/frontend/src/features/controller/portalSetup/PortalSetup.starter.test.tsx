/**
 * Portal setup, the starter stories (exercise-portal story 21): the first press, a repeat, the
 * 409 `detail`, a generic failure, the busy state, the live region and the content re-read. Runs
 * against the in-memory mock.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { api } from '@/core/services/api'
import { seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import { contentKeys } from '../content/useContentData'
import { renderRunSheet } from '../runSheet/runSheetTestHarness'
import { PortalSetup } from './PortalSetup'
import { resetPortalSetupMock } from './portalSetupMock'

vi.mock('@/core/config/offeredFeatures', async () =>
  (await import('@/test/offeredFeatures')).offeredFeaturesMock())

beforeEach(() => resetPortalSetupMock())
afterEach(() => vi.restoreAllMocks())

const SEED = '/portal/filler/seed'
const GENERIC = 'The starter stories could not be added. Try again.'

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
  it('says what the first press added, in a polite live region that was already there', async () => {
    const post = vi.spyOn(api, 'post')
    await open()
    expect(screen.getByRole('region', { name: 'Starter stories' })).toContainElement(button())
    expect(button()).toHaveAccessibleDescription(/safe to press again/)
    const region = result()
    expect(region).toHaveAttribute('role', 'status')
    expect(region).toBeEmptyDOMElement()

    fireEvent.click(button())
    await says('Added 13 stories: 4 published now, 9 scheduled.')
    expect(result()).toBe(region)
    expect(post).toHaveBeenCalledTimes(1)
    expect(post.mock.calls[0]?.[0]).toBe(SEED)
    expect(post.mock.calls[0]?.[1]).toBeUndefined()
    expect(button()).toBeEnabled()
  })

  it('says a second press skipped everything', async () => {
    await open()
    fireEvent.click(button())
    await says('Added 13 stories: 4 published now, 9 scheduled.')
    fireEvent.click(button())
    await says('All starter stories are already in this exercise (13 skipped).')
  })

  it('says both counts when only some were new', async () => {
    vi.spyOn(api, 'post').mockResolvedValueOnce(
      { data: { created: 2, skipped: 11, published: 0, scheduled: 2 } })
    await open()
    fireEvent.click(button())
    await says('Added 2, skipped 11.')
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
    ['a server error', refusal(500, { detail: 'stack trace' })],
    ['a 409 with no detail', refusal(409, {})],
    ['a network failure', new Error('offline')],
  ])('shows a retry message for %s, and a retry works', async (_name, failure) => {
    vi.spyOn(api, 'post').mockRejectedValueOnce(failure)
    await open()
    fireEvent.click(button())
    await says(GENERIC)
    fireEvent.click(button())
    await says('Added 13 stories: 4 published now, 9 scheduled.')
  })

  it('does not report success for an answer of the wrong shape', async () => {
    vi.spyOn(api, 'post').mockResolvedValueOnce({ data: { created: 13 } })
    await open()
    fireEvent.click(button())
    await says(GENERIC)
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
    fireEvent.click(button())
    expect(post).toHaveBeenCalledTimes(1)
    // jsdom keeps focus on a disabled button; browsers drop it.
    button().blur()
    release()
    await says('Added 13 stories: 4 published now, 9 scheduled.')
    expect(button()).toHaveTextContent('Add starter stories')
    expect(button()).toHaveFocus()
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('marks this exercise\'s content lists stale afterwards', async () => {
    const view = await open()
    const invalidate = vi.spyOn(view.queryClient, 'invalidateQueries')
    fireEvent.click(button())
    await says('Added 13 stories: 4 published now, 9 scheduled.')
    expect(invalidate).toHaveBeenCalledWith({ queryKey: contentKeys.all('ex-mock-0001') })
  })

  it('has no serious axe violation, before and after a press', async () => {
    const view = await open()
    expect(await seriousAxeViolations(view.container)).toEqual([])
    fireEvent.click(button())
    await says('Added 13 stories: 4 published now, 9 scheduled.')
    expect(await seriousAxeViolations(view.container)).toEqual([])
  })
})
