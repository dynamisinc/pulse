/**
 * Portal setup, the Resources shelf (exercise-portal story 16): add, edit, reorder, hide, soft
 * delete with a confirmation, the 25 limit, inline server errors and the 409 recovery. Runs
 * against the in-memory mock. Also axe over the whole page.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { api } from '@/core/services/api'
import { seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import { installProseMirrorPolyfills } from '../content/article/articleTestSetup'
import { renderRunSheet } from '../runSheet/runSheetTestHarness'
import { PortalSetup } from './PortalSetup'
import {
  editPortalSetupMockResource,
  fillPortalSetupMockShelf,
  resetPortalSetupMock,
} from './portalSetupMock'

beforeAll(installProseMirrorPolyfills)
beforeEach(resetPortalSetupMock)
afterEach(() => vi.restoreAllMocks())

const FIRST = 'mock-resource-1'
const SECOND = 'mock-resource-2'

const field = (label: RegExp) => within(screen.getByTestId('resource-editor'))
  .getByRole('textbox', { name: label }) as HTMLInputElement
const type = (label: RegExp, value: string) =>
  fireEvent.change(field(label), { target: { value } })
const saveResource = () => fireEvent.click(screen.getByTestId('resource-save'))
const titles = () => within(screen.getByRole('list', { name: 'Resources in shelf order' }))
  .queryAllByRole('listitem')
  .map(row => row.querySelector('strong')?.textContent)

async function open() {
  const view = renderRunSheet(<PortalSetup />)
  await screen.findByTestId(`resource-row-${FIRST}`)
  return view
}

describe('the Resources shelf', () => {
  it('adds a resource', async () => {
    const post = vi.spyOn(api, 'post')
    await open()
    expect(screen.getByTestId('resource-count')).toHaveTextContent('2 of 25')
    fireEvent.click(screen.getByTestId('resource-add'))
    expect(field(/^Title/)).toHaveFocus()
    expect(await screen.findByRole('textbox', { name: 'Body' })).toBeInTheDocument()
    type(/^Title/, 'Radio channels')
    type(/^Summary/, 'Which channel to use.')
    saveResource()
    await screen.findByText('Saved Radio channels.')
    expect(post.mock.calls[0]?.[1]).toEqual({
      title: 'Radio channels', summary: 'Which channel to use.', bodyHtml: null,
      mediaAssetId: null, visible: true, version: 0,
    })
    expect(titles()).toContain('Radio channels')
    expect(screen.queryByTestId('resource-editor')).not.toBeInTheDocument()
  })

  it('edits a resource with its version and keeps the stored body', async () => {
    const put = vi.spyOn(api, 'put')
    await open()
    fireEvent.click(screen.getByTestId(`resource-edit-${FIRST}`))
    await screen.findByRole('textbox', { name: 'Body' })
    type(/^Title/, 'Quick start')
    saveResource()
    await screen.findByText('Saved Quick start.')
    expect(put.mock.calls[0]?.[0]).toBe(`/portal/resources/${FIRST}`)
    expect(put.mock.calls[0]?.[1]).toMatchObject({
      title: 'Quick start', bodyHtml: '<p>Read this before the exercise starts.</p>', version: 1,
    })
    await waitFor(() => expect(screen.getByTestId(`resource-edit-${FIRST}`)).toHaveFocus())
  })

  it('shows the server\'s validation on the field it names, keeping the input', async () => {
    await open()
    fireEvent.click(screen.getByTestId('resource-add'))
    type(/^Summary/, 'kept')
    saveResource()
    expect(await screen.findByTestId('resource-problem')).toHaveTextContent('A title is required.')
    expect(screen.getByTestId('resource-problem')).toHaveAttribute('role', 'alert')
    expect(field(/^Title/)).toHaveAttribute('aria-invalid', 'true')
    expect(field(/^Title/)).toHaveAccessibleDescription('A title is required.')
    expect(field(/^Summary/).value).toBe('kept')
  })

  it('keeps typed input on a 409 and saves after reload and reapply', async () => {
    const put = vi.spyOn(api, 'put')
    await open()
    fireEvent.click(screen.getByTestId(`resource-edit-${FIRST}`))
    type(/^Title/, 'My title')
    editPortalSetupMockResource(FIRST, { summary: 'Their summary' })
    saveResource()
    expect(await screen.findByTestId('resource-problem')).toHaveTextContent('Changed by someone else')
    expect(field(/^Title/).value).toBe('My title')
    fireEvent.click(screen.getByTestId('resource-recover'))
    await waitFor(() => expect(field(/^Summary/).value).toBe('Their summary'))
    expect(field(/^Title/).value).toBe('My title')
    saveResource()
    await screen.findByText('Saved My title.')
    expect(put.mock.calls.at(-1)?.[1]).toMatchObject({
      title: 'My title', summary: 'Their summary', version: 2,
    })
  })

  it('offers to keep the text as new when the resource was deleted meanwhile', async () => {
    const view = await open()
    fireEvent.click(screen.getByTestId(`resource-edit-${FIRST}`))
    type(/^Title/, 'Still wanted')
    await api.delete(`/portal/resources/${FIRST}`, {
      adapter: (await import('./portalSetupMock')).portalSetupMockAdapter,
    })
    saveResource()
    expect(await screen.findByTestId('resource-problem')).toHaveTextContent('deleted by someone else')
    fireEvent.click(screen.getByTestId('resource-recover'))
    saveResource()
    await screen.findByText('Saved Still wanted.')
    view.unmount()
  })

  it('reorders with buttons', async () => {
    const post = vi.spyOn(api, 'post')
    await open()
    expect(screen.getByTestId(`resource-up-${FIRST}`)).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Move down: Participant quick-start guide' }))
    await screen.findByText('Moved Participant quick-start guide to position 2 of 2.')
    expect(post.mock.calls[0]?.[0]).toBe('/portal/resources/reorder')
    expect(post.mock.calls[0]?.[1]).toEqual({ orderedIds: [SECOND, FIRST] })
    expect(titles()).toEqual(['Ground rules', 'Participant quick-start guide'])
    await waitFor(() => expect(screen.getByTestId(`resource-up-${FIRST}`)).toHaveFocus())
  })

  it('hides and shows, with the state in words', async () => {
    const put = vi.spyOn(api, 'put')
    await open()
    const row = screen.getByTestId(`resource-row-${FIRST}`)
    expect(row).toHaveTextContent('Visible')
    fireEvent.click(screen.getByTestId(`resource-toggle-${FIRST}`))
    await waitFor(() => expect(row).toHaveTextContent('Hidden'))
    expect(put.mock.calls[0]?.[1]).toMatchObject({ visible: false, version: 1 })
    expect(put.mock.calls[0]?.[1]).toHaveProperty('title', 'Participant quick-start guide')
  })

  it('reloads and says so when a row action is stale', async () => {
    await open()
    editPortalSetupMockResource(FIRST, { summary: 'changed' })
    fireEvent.click(screen.getByTestId(`resource-toggle-${FIRST}`))
    expect(await screen.findByTestId('resources-problem'))
      .toHaveTextContent('The list has been reloaded; try again.')
    await screen.findByText('changed')
  })

  it('deletes only after a confirmation', async () => {
    const del = vi.spyOn(api, 'delete')
    await open()
    fireEvent.click(screen.getByTestId(`resource-delete-${FIRST}`))
    const dialog = await screen.findByRole('dialog', { name: 'Delete resource?' })
    fireEvent.click(within(dialog).getByTestId('resource-delete-dialog-cancel'))
    expect(del).not.toHaveBeenCalled()

    fireEvent.click(screen.getByTestId(`resource-delete-${FIRST}`))
    fireEvent.click(await screen.findByTestId('resource-delete-dialog-confirm'))
    await screen.findByText('Deleted Participant quick-start guide.')
    expect(del.mock.calls[0]?.[0]).toBe(`/portal/resources/${FIRST}`)
    await waitFor(() => expect(titles()).toEqual(['Ground rules']))
  })

  it('stops at 25 and says why', async () => {
    fillPortalSetupMockShelf(25)
    await open()
    expect(screen.getByTestId('resource-count')).toHaveTextContent('25 of 25')
    expect(screen.getByTestId('resource-add')).toBeDisabled()
    expect(screen.getByTestId('resource-add'))
      .toHaveAccessibleDescription('The shelf is full (25 resources). Delete one to add another.')
  })

  it('shows the server\'s limit refusal inline', async () => {
    fillPortalSetupMockShelf(24)
    await open()
    fireEvent.click(screen.getByTestId('resource-add'))
    fillPortalSetupMockShelf(25)
    type(/^Title/, 'One too many')
    saveResource()
    expect(await screen.findByTestId('resource-problem')).toHaveTextContent('limit of 25')
    expect(field(/^Title/).value).toBe('One too many')
  })
})

describe('accessibility (NFR-001)', () => {
  it('has no serious axe violation, with the editor and the delete dialog open', async () => {
    const view = await open()
    await screen.findByText('Press Room channel is off')
    expect(await seriousAxeViolations(view.container)).toEqual([])
    fireEvent.click(screen.getByTestId(`resource-edit-${FIRST}`))
    await screen.findByRole('textbox', { name: 'Body' })
    expect(await seriousAxeViolations(view.container)).toEqual([])
    fireEvent.click(screen.getByTestId('resource-cancel'))
    fireEvent.click(screen.getByTestId(`resource-delete-${FIRST}`))
    // The dialog itself: MUI's focus-trap sentinels around it are aria-hidden by design.
    expect(await seriousAxeViolations(await screen.findByRole('dialog'))).toEqual([])
  })
})
