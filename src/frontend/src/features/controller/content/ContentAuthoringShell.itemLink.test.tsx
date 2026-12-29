/**
 * The `?item={id}` deep link (weather story 12): the shell opens that item's editor, reading it by
 * id; a read-only role gets the preview; an id the server does not have shows "not found".
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { renderRunSheet } from '../runSheet/runSheetTestHarness'
import { ContentAuthoringShell } from './ContentAuthoringShell'
import { ContentAuthoringRoute } from './ContentAuthoringRoute'
import { contentMock, resetContentMock } from './contentMock'
import { DRAFT_ID } from './contentTestKit'

vi.mock('@/core/config/offeredFeatures', async () =>
  (await import('@/test/offeredFeatures')).offeredFeaturesMock())

const access = vi.hoisted(() => ({ canControl: true }))
vi.mock('@/features/controller/access/useCanControl', () => ({
  useCanControl: () => access.canControl,
  useCanEditContent: () => access.canControl,
  useCanStaffPost: () => access.canControl,
  useCanStaffPin: () => access.canControl,
}))
// The route's staff frame is not under test: only that it passes the parameters through.
vi.mock('@/features/staffShell/StaffShellFrame', () => ({
  StaffShellFrame: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}))

const UNKNOWN_ID = '00000000-0000-4000-8000-000000000999'

beforeEach(() => {
  access.canControl = true
  resetContentMock()
  vi.restoreAllMocks()
})

describe('ContentAuthoringShell: ?item=', () => {
  it('opens the editor for an item that is not in the loaded list', async () => {
    vi.spyOn(contentMock, 'list').mockResolvedValue([])
    renderRunSheet(<ContentAuthoringShell initialItemId={DRAFT_ID} />)
    expect(await screen.findByTestId('content-editor-view')).toBeInTheDocument()
    expect(screen.queryByTestId('content-linked-loading')).not.toBeInTheDocument()
  })

  it('shows "not found" and no content for an id this exercise does not have', async () => {
    renderRunSheet(<ContentAuthoringShell initialItemId={UNKNOWN_ID} />)
    expect(await screen.findByTestId('content-linked-error'))
      .toHaveTextContent('not found in this exercise')
    expect(screen.queryByTestId('content-editor-view')).not.toBeInTheDocument()
    expect(screen.queryByTestId('content-preview-pane')).not.toBeInTheDocument()
  })

  it('gives a read-only role the preview, never the editor', async () => {
    access.canControl = false
    renderRunSheet(<ContentAuthoringShell initialItemId={DRAFT_ID} />)
    expect(await screen.findByTestId('content-preview-pane')).toBeInTheDocument()
    expect(screen.queryByTestId('content-editor-view')).not.toBeInTheDocument()
    expect(screen.queryByTestId('new-group')).not.toBeInTheDocument()
  })

  it('shows "not found" to a read-only role too', async () => {
    access.canControl = false
    renderRunSheet(<ContentAuthoringShell initialItemId={UNKNOWN_ID} />)
    expect(await screen.findByTestId('content-linked-error')).toBeInTheDocument()
    expect(screen.queryByTestId('content-preview-pane')).not.toBeInTheDocument()
  })

  it('is read from the URL by the route, and ?preview= still previews', async () => {
    const { unmount } = renderRunSheet(
      <MemoryRouter initialEntries={[`/staff/content?item=${DRAFT_ID}`]}>
        <ContentAuthoringRoute />
      </MemoryRouter>,
    )
    expect(await screen.findByTestId('content-editor-view')).toBeInTheDocument()
    unmount()
    renderRunSheet(
      <MemoryRouter initialEntries={[`/staff/content?preview=${DRAFT_ID}`]}>
        <ContentAuthoringRoute />
      </MemoryRouter>,
    )
    expect(await screen.findByTestId('content-preview-pane')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('new-group')).toBeInTheDocument())
    expect(screen.queryByTestId('content-editor-view')).not.toBeInTheDocument()
  })
})
