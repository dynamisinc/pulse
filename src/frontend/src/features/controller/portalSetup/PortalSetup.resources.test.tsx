/**
 * Portal setup, the Resources shelf (exercise-portal story 16): add, edit, reorder, hide, soft
 * delete with a confirmation, the 25 limit, inline server errors and the 409 recovery. Runs
 * against the in-memory mock. Also axe over the whole page.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { api } from '@/core/services/api'
import { uploadPickedMedia } from '@/core/media/uploadMedia'
import { installFakeUploader, type FakeUploader } from '@/test/fakeMediaUploader'
import { mediaFixture, seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import { installProseMirrorPolyfills } from '../content/article/articleTestSetup'
import { renderRunSheet } from '../runSheet/runSheetTestHarness'
import { PortalSetup } from './PortalSetup'
import {
  editPortalSetupMockResource,
  fillPortalSetupMockShelf,
  portalSetupMockAdapter,
  resetPortalSetupMock,
} from './portalSetupMock'

beforeAll(installProseMirrorPolyfills)
// The body editor is a lazy chunk: load it once here, so a slow first import on a busy machine
// is not charged to whichever test opens the editor first.
beforeAll(() => import('./ResourceBodyEditor'), 120_000)
vi.mock('@/core/config/offeredFeatures', async () =>
  (await import('@/test/offeredFeatures')).offeredFeaturesMock())
vi.mock('@/core/media/uploadMedia', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/media/uploadMedia')>()
  return { ...actual, uploadPickedMedia: vi.fn() }
})

let uploader: FakeUploader

beforeEach(() => {
  resetPortalSetupMock()
  uploader = installFakeUploader(vi.mocked(uploadPickedMedia))
})
afterEach(() => vi.restoreAllMocks())

const FIRST = 'mock-resource-1'
const SECOND = 'mock-resource-2'

/** Holds the next matching request until the returned function is called. */
function holdNext(method: 'get' | 'put', url: string): () => void {
  let release: () => void = () => undefined
  const gate = new Promise<void>(resolve => { release = resolve })
  const real = api[method].bind(api) as (...args: unknown[]) => Promise<never>
  let held = false
  vi.spyOn(api, method).mockImplementation((async (...args: unknown[]) => {
    if (!held && args[0] === url) {
      held = true
      await gate
    }
    return real(...args)
  }) as never)
  return () => release()
}

const refusal = (status: number, detail: string) => Object.assign(new Error(String(status)), {
  isAxiosError: true,
  response: { status, data: { detail } },
})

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
    await api.delete(`/portal/resources/${FIRST}`, { adapter: portalSetupMockAdapter })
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

  it('keeps the attachment when hiding a resource that has one', async () => {
    editPortalSetupMockResource(FIRST, { media: mediaFixture({ id: 'asset-7', role: 'inline' }) })
    const put = vi.spyOn(api, 'put')
    await open()
    fireEvent.click(screen.getByTestId(`resource-toggle-${FIRST}`))
    await waitFor(() => expect(put).toHaveBeenCalled())
    expect(put.mock.calls[0]?.[1]).toMatchObject({ visible: false, mediaAssetId: 'asset-7' })
  })

  it('keeps a stored attachment id whose media could not be signed', async () => {
    // The mock supplies `mediaAssetId`. The real API sends it only once the backend change on
    // `claude/portal04-resource-media-id` merges.
    const stored = { media: null, mediaAssetId: 'asset-9' }
    editPortalSetupMockResource(FIRST, stored)
    const put = vi.spyOn(api, 'put')
    await open()
    fireEvent.click(screen.getByTestId(`resource-toggle-${FIRST}`))
    await waitFor(() => expect(put).toHaveBeenCalled())
    expect(put.mock.calls[0]?.[1]).toMatchObject({ mediaAssetId: 'asset-9' })
    await waitFor(() =>
      expect(screen.getByTestId(`resource-row-${FIRST}`)).toHaveTextContent('Hidden'))
    fireEvent.click(screen.getByTestId(`resource-edit-${FIRST}`))
    expect(screen.getByTestId('resource-image')).toHaveTextContent('preview is unavailable')
  })

  it('keeps focus on the moved row across two Move down presses', async () => {
    fillPortalSetupMockShelf(3)
    await open()
    const down = screen.getByTestId(`resource-down-${FIRST}`)
    down.focus()
    fireEvent.click(down)
    await screen.findByText('Moved Participant quick-start guide to position 2 of 3.')
    await waitFor(() => expect(screen.getByTestId(`resource-down-${FIRST}`)).toHaveFocus())

    fireEvent.click(document.activeElement as HTMLElement)
    await screen.findByText('Moved Participant quick-start guide to position 3 of 3.')
    // At the end, Move down is off, so focus goes to the same row's Move up.
    await waitFor(() => expect(screen.getByTestId(`resource-up-${FIRST}`)).toHaveFocus())
    expect(titles()).toEqual(['Ground rules', 'Resource 3', 'Participant quick-start guide'])
  })

  it('shows a retryable message, with no recover button, when Add hits a busy shelf', async () => {
    const post = vi.spyOn(api, 'post').mockRejectedValueOnce(Object.assign(new Error('409'), {
      isAxiosError: true,
      response: { status: 409, data: { detail: 'busy' } },
    }))
    await open()
    fireEvent.click(screen.getByTestId('resource-add'))
    type(/^Title/, 'Maps')
    saveResource()
    expect(await screen.findByTestId('resource-problem')).toHaveTextContent('try again in a moment')
    expect(screen.queryByTestId('resource-recover')).not.toBeInTheDocument()
    expect(field(/^Title/).value).toBe('Maps')
    saveResource()
    await screen.findByText('Saved Maps.')
    expect(post).toHaveBeenCalledTimes(2)
  })

  it('reloads the list when the resource to delete is already gone', async () => {
    await open()
    fireEvent.click(screen.getByTestId(`resource-delete-${FIRST}`))
    await api.delete(`/portal/resources/${FIRST}`, { adapter: portalSetupMockAdapter })
    fireEvent.click(await screen.findByTestId('resource-delete-dialog-confirm'))
    expect(await screen.findByTestId('resources-problem')).toHaveTextContent('already deleted')
    await waitFor(() => expect(titles()).toEqual(['Ground rules']))
    expect(screen.queryByTestId('resource-delete-dialog')).not.toBeInTheDocument()
  })

  it('moves focus to the neighbouring row after a delete', async () => {
    await open()
    fireEvent.click(screen.getByTestId(`resource-delete-${FIRST}`))
    fireEvent.click(await screen.findByTestId('resource-delete-dialog-confirm'))
    await waitFor(() => expect(titles()).toEqual(['Ground rules']))
    await waitFor(() => expect(screen.getByTestId(`resource-edit-${SECOND}`)).toHaveFocus())
  })

  it('links a body or image refusal to its control', async () => {
    const detail = 'The body is too long. The media asset is not usable.'
    vi.spyOn(api, 'post').mockRejectedValueOnce(Object.assign(new Error('400'), {
      isAxiosError: true,
      response: { status: 400, data: { detail } },
    }))
    await open()
    fireEvent.click(screen.getByTestId('resource-add'))
    const body = await screen.findByRole('textbox', { name: 'Body' })
    type(/^Title/, 'Maps')
    saveResource()
    await screen.findByTestId('resource-problem')
    await waitFor(() => expect(body).toHaveAccessibleDescription(/The body is too long\./))
    expect(screen.getByRole('button', { name: 'Upload image: Image (optional)' }))
      .toHaveAccessibleDescription('The media asset is not usable.')
  })

  it('keeps what is typed while Reload and reapply is running', async () => {
    await open()
    fireEvent.click(screen.getByTestId(`resource-edit-${FIRST}`))
    type(/^Title/, 'My title')
    editPortalSetupMockResource(FIRST, { visible: false })
    saveResource()
    // The button takes focus just after it appears; a late one would pull focus back to it.
    await waitFor(() => expect(screen.getByTestId('resource-recover')).toHaveFocus())
    const release = holdNext('get', '/portal/resources')
    fireEvent.click(screen.getByTestId('resource-recover'))
    type(/^Summary/, 'typed during the reload')
    release()
    await waitFor(() => expect(screen.getByTestId('resource-announce'))
      .toHaveTextContent('reapplied your changes'))
    expect(field(/^Summary/).value).toBe('typed during the reload')
    expect(field(/^Title/).value).toBe('My title')
  })

  it('says an upload is still running, over an earlier reapplied message', async () => {
    await open()
    fireEvent.click(screen.getByTestId(`resource-edit-${FIRST}`))
    type(/^Title/, 'My title')
    editPortalSetupMockResource(FIRST, { visible: false })
    saveResource()
    fireEvent.click(await screen.findByTestId('resource-recover'))
    await waitFor(() => expect(screen.getByTestId('resource-announce'))
      .toHaveTextContent('reapplied your changes'))
    fireEvent.change(screen.getByTestId('resource-image-input'), {
      target: { files: [new File(['x'], 'a.png', { type: 'image/png' })] },
    })
    await waitFor(() => expect(uploader.pending).toHaveLength(1))
    saveResource()
    expect(screen.getByTestId('resource-announce'))
      .toHaveTextContent('Wait for the upload to finish, then save.')
  })

  it('does not take focus from a field being typed in when a reload finishes', async () => {
    await open()
    fireEvent.click(screen.getByTestId(`resource-edit-${FIRST}`))
    type(/^Title/, 'My title')
    editPortalSetupMockResource(FIRST, { visible: false })
    saveResource()
    // The button takes focus just after it appears; a late one would pull focus back to it.
    await waitFor(() => expect(screen.getByTestId('resource-recover')).toHaveFocus())
    const release = holdNext('get', '/portal/resources')
    fireEvent.click(screen.getByTestId('resource-recover'))
    field(/^Summary/).focus()
    release()
    await waitFor(() => expect(screen.getByTestId('resource-announce'))
      .toHaveTextContent('reapplied your changes'))
    expect(field(/^Summary/)).toHaveFocus()
  })

  it('leaves another editor alone when a cancelled editor\'s save answers late', async () => {
    await open()
    fireEvent.click(screen.getByTestId(`resource-edit-${FIRST}`))
    type(/^Title/, 'Saved late')
    const release = holdNext('put', `/portal/resources/${FIRST}`)
    saveResource()
    fireEvent.click(screen.getByTestId('resource-cancel'))
    fireEvent.click(screen.getByTestId(`resource-edit-${SECOND}`))
    type(/^Title/, 'Still typing')
    release()
    await screen.findByText('Saved Saved late.')
    await waitFor(() => expect(titles()).toContain('Saved late'))
    expect(field(/^Title/).value).toBe('Still typing')
  })

  it('ignores Edit while a row command runs, without disabling the button', async () => {
    await open()
    const release = holdNext('put', `/portal/resources/${FIRST}`)
    fireEvent.click(screen.getByTestId(`resource-toggle-${FIRST}`))
    const edit = screen.getByTestId(`resource-edit-${SECOND}`)
    expect(edit).toBeEnabled()
    fireEvent.click(edit)
    expect(screen.queryByTestId('resource-editor')).not.toBeInTheDocument()
    release()
    await screen.findByText('Participant quick-start guide is now hidden from participants.')
    fireEvent.click(edit)
    expect(screen.getByTestId('resource-editor')).toBeInTheDocument()
  })

  it('focuses the choose button when the image is removed', async () => {
    editPortalSetupMockResource(FIRST, { media: mediaFixture({ role: 'inline' }) })
    await open()
    fireEvent.click(screen.getByTestId(`resource-edit-${FIRST}`))
    fireEvent.click(screen.getByTestId('resource-image-remove'))
    expect(screen.getByTestId('resource-image-choose')).toHaveFocus()
  })

  it('keeps focus in the form on "Keep as a new resource"', async () => {
    await open()
    fireEvent.click(screen.getByTestId(`resource-edit-${FIRST}`))
    await api.delete(`/portal/resources/${FIRST}`, { adapter: portalSetupMockAdapter })
    saveResource()
    fireEvent.click(await screen.findByTestId('resource-recover'))
    expect(field(/^Title/)).toHaveFocus()
  })

  it('puts an unusable stored attachment\'s refusal beside the attachment', async () => {
    const detail = 'The media asset is not usable: it must be an image uploaded to this exercise.'
    editPortalSetupMockResource(FIRST, { media: null, mediaAssetId: 'gone' } as object)
    vi.spyOn(api, 'put').mockRejectedValueOnce(refusal(400, detail))
    await open()
    fireEvent.click(screen.getByTestId(`resource-edit-${FIRST}`))
    saveResource()
    const beside = await screen.findByTestId('resource-media-error')
    expect(beside).toHaveTextContent(`${detail} Remove or replace the attachment, then save.`)
    expect(beside).toHaveAttribute('role', 'alert')
    expect(screen.queryByTestId('resource-problem')).not.toBeInTheDocument()
    expect(screen.getByTestId('resource-image-choose')).toHaveFocus()
    fireEvent.click(screen.getByTestId('resource-image-remove'))
    expect(screen.queryByTestId('resource-media-error')).not.toBeInTheDocument()
  })

  it('points a refused hide at Edit when the attachment is the problem', async () => {
    vi.spyOn(api, 'put').mockRejectedValueOnce(refusal(400, 'The media asset is not usable.'))
    await open()
    fireEvent.click(screen.getByTestId(`resource-toggle-${FIRST}`))
    expect(await screen.findByTestId('resources-problem'))
      .toHaveTextContent('Use Edit on that resource to remove or replace the attachment.')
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
