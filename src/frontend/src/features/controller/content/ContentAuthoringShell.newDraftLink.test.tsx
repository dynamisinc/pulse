/**
 * Weather story 12, "Add item at…": `?new={kind}&at={ISO}` opens a new draft whose FIRST Schedule
 * offers that scenario time. Also pins that without the parameters every kind schedules as before,
 * and that the route follows a parameter change.
 *
 * The real kind editors are replaced by `TestEditor` (no readiness rules), so a draft can reach the
 * Schedule dialog with a headline alone.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { RouterProvider, createMemoryRouter } from 'react-router-dom'
import { resetExerciseClock, setExerciseClock } from '@/core/clock'
import { editorOf, inEditor } from './article/articleTestKit'
import { installProseMirrorPolyfills } from './article/articleTestSetup'
import { CONTENT_KINDS, type ContentKind } from '@/features/channels/contract'
import { renderRunSheet } from '../runSheet/runSheetTestHarness'
import { ContentAuthoringRoute } from './ContentAuthoringRoute'
import { ScheduleDialog } from './ScheduleDialog'
import { resetContentMock } from './contentMock'
import { DRAFT_ID, TestEditor, serverItem } from './contentTestKit'
import { registerContentKindEditor, resetContentKindEditorsForTests } from './kindEditors'
import { newDraftHref, readNewDraftLink } from './newDraftLink'
import { instantToZonedLocal } from './zonedTime'

vi.mock('./editors', () => ({}))
vi.mock('@/core/config/offeredFeatures', async () =>
  (await import('@/test/offeredFeatures')).offeredFeaturesMock())

const access = vi.hoisted(() => ({ canControl: true }))
vi.mock('@/features/controller/access/useCanControl', async importOriginal => ({
  ...(await importOriginal<object>()),
  useCanControl: () => access.canControl,
  useCanWriteChannelContent: () => access.canControl,
  useCanEditContent: () => access.canControl,
  useCanStaffPost: () => access.canControl,
  useCanStaffPin: () => access.canControl,
}))
vi.mock('@/features/staffShell/StaffShellFrame', () => ({
  StaffShellFrame: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}))

const NOW = Date.parse('2026-12-02T15:00:00Z')
const LATER = '2026-12-04T18:30:00.000Z'
const LATEST = '2026-12-05T09:00:00.000Z'
const EARLIER = '2026-12-02T14:00:00.000Z'
let now = NOW

beforeEach(() => {
  access.canControl = true
  now = NOW
  setExerciseClock({ scenarioNow: () => new Date(now) })
  resetContentMock()
  resetContentKindEditorsForTests()
  for (const kind of CONTENT_KINDS) registerContentKindEditor(kind, TestEditor)
})

afterEach(() => {
  resetExerciseClock()
})

function renderAt(url: string) {
  const router = createMemoryRouter(
    [{ path: '/staff/content', element: <ContentAuthoringRoute /> }],
    { initialEntries: [url] },
  )
  renderRunSheet(<RouterProvider router={router} />)
  return router
}

const typeHeadline = async (text = 'A new item') => {
  // A linked draft mounts before the outlets load; it takes its outlet when they arrive.
  await waitFor(() => expect(screen.getByTestId<HTMLSelectElement>('shell-outlet').value).not.toBe(''))
  fireEvent.change(await screen.findByLabelText('Test headline'), { target: { value: text } })
}

/** Opens Schedule and returns the field's value. */
async function openSchedule(): Promise<string> {
  fireEvent.click(screen.getByTestId('action-schedule'))
  return (await screen.findByTestId<HTMLInputElement>('schedule-time')).value
}

const closeSchedule = () => fireEvent.click(screen.getByTestId('schedule-dialog-cancel'))

/** The dialog's usual default (ten minutes ahead), in the exercise zone the field names. */
function usual(): string {
  const label = screen.getByTestId('schedule-time').closest('.MuiFormControl-root')?.textContent ?? ''
  const zone = /scenario time, ([^)]+)\)/.exec(label)?.[1] ?? ''
  return instantToZonedLocal(new Date(now + 10 * 60_000), zone)
}

function local(iso: string): string {
  const label = screen.getByTestId('schedule-time').closest('.MuiFormControl-root')?.textContent ?? ''
  const zone = /scenario time, ([^)]+)\)/.exec(label)?.[1] ?? ''
  return instantToZonedLocal(new Date(iso), zone)
}

describe('newDraftLink', () => {
  it('round-trips kind and time through the URL', () => {
    const href = newDraftHref({ kind: 'forecast', at: '2026-12-04T13:30:00+05:30' })
    const params = new URL(href, 'http://x').searchParams
    expect(href.startsWith('/staff/content?new=forecast&at=')).toBe(true)
    expect(readNewDraftLink(params.get('new'), params.get('at')))
      .toEqual({ kind: 'forecast', at: '2026-12-04T13:30:00+05:30' })
  })
})

describe('newDraftLink: zone', () => {
  const read = (zone: string | null) => readNewDraftLink('forecast', LATER, zone)

  it('round-trips a zone, and leaves it out of the URL when there is none', () => {
    const href = newDraftHref({ kind: 'forecast', at: LATER, zone: 'harbor-point' })
    expect(href.endsWith('&zone=harbor-point')).toBe(true)
    expect(read(new URL(href, 'http://x').searchParams.get('zone')))
      .toEqual({ kind: 'forecast', at: LATER, zone: 'harbor-point' })
    expect(newDraftHref({ kind: 'forecast', at: LATER })).not.toContain('zone')
  })

  it.each([null, '', 'Harbor Point', '../x', '<b>', 'a'.repeat(81)])(
    'drops the zone %s and keeps the rest of the link',
    zone => {
      expect(read(zone)).toStrictEqual({ kind: 'forecast', at: LATER })
    },
  )

  it('is not a link on its own', () => {
    expect(readNewDraftLink(null, null, 'harbor-point')).toBeNull()
  })
})

describe('Channel content: ?new=&at=', () => {
  it.each(['weather_product', 'forecast'] as const)(
    'opens a new %s whose first Schedule offers the chosen time, and only the first',
    async (kind: ContentKind) => {
      renderAt(`/staff/content?new=${kind}&at=${LATER}`)
      await typeHeadline()
      expect(screen.getByTestId('editor-title')).toHaveTextContent(/^New /)
      expect(await openSchedule()).toBe(local(LATER))
      expect(screen.queryByTestId('schedule-missed-note')).not.toBeInTheDocument()
      closeSchedule()
      expect(await openSchedule()).toBe(usual())
    },
  )

  it('schedules the draft at the chosen time', async () => {
    renderAt(`/staff/content?new=forecast&at=${LATER}`)
    await typeHeadline()
    await openSchedule()
    fireEvent.click(screen.getByTestId('schedule-dialog-confirm'))
    await waitFor(() => expect(screen.getByTestId('content-notice')).toHaveTextContent('Scheduled.'))
    fireEvent.click(screen.getByTestId('action-unschedule'))
    fireEvent.click(await screen.findByTestId('unschedule-dialog-confirm'))
    await waitFor(() => expect(screen.getByTestId('action-schedule')).toBeEnabled())
    expect(await openSchedule()).toBe(usual())
  })

  it('falls back to the usual time, with a note, when the chosen time has passed', async () => {
    renderAt(`/staff/content?new=weather_product&at=${LATER}`)
    await typeHeadline()
    now = Date.parse(LATER) + 60_000
    expect(await openSchedule()).toBe(usual())
    expect(screen.getByTestId('schedule-missed-note')).toHaveTextContent('already passed')
  })

  it('does not carry the time to another draft or item', async () => {
    renderAt(`/staff/content?new=weather_product&at=${LATER}`)
    await typeHeadline()
    fireEvent.click(screen.getByTestId('editor-back'))
    fireEvent.click(await screen.findByTestId('new-kind-weather_product'))
    await typeHeadline('Another')
    expect(await openSchedule()).toBe(usual())
  })

  it.each([
    ['an unknown kind', `new=podcast&at=${LATER}`],
    ['a non-weather kind', `new=article&at=${LATER}`],
    ['no time', 'new=forecast'],
    ['no kind', `at=${LATER}`],
    ['a time that is not ISO', 'new=forecast&at=tomorrow'],
    ['an impossible time', 'new=forecast&at=2026-13-45T99:00:00Z'],
  ])('ignores %s: the list, with a note', async (_name, query) => {
    renderAt(`/staff/content?${query}`)
    expect(await screen.findByTestId('new-group')).toBeInTheDocument()
    expect(screen.queryByTestId('content-editor-view')).not.toBeInTheDocument()
    expect(screen.getByTestId('content-notice')).toHaveTextContent('could not be used')
  })

  it('gives a read-only role no editor', async () => {
    access.canControl = false
    renderAt(`/staff/content?new=forecast&at=${LATER}`)
    expect(await screen.findByTestId('content-list')).toBeInTheDocument()
    expect(screen.queryByTestId('content-editor-view')).not.toBeInTheDocument()
    expect(screen.queryByTestId('new-group')).not.toBeInTheDocument()
  })
})

describe('ScheduleDialog: an asked-for time the field cannot hold', () => {
  it('offers the usual time without saying it has passed', async () => {
    renderRunSheet(
      <ScheduleDialog
        item={serverItem(DRAFT_ID)}
        ownsDeliveryOptions={false}
        suggestedSeverity={null}
        outletHandle={null}
        // Past year 9999 in any zone, so it has no datetime-local form.
        defaultScenarioTime="9999-12-31T23:59:00-23:00"
        onClose={() => undefined}
        onDone={() => undefined}
      />,
    )
    const field = await screen.findByTestId<HTMLInputElement>('schedule-time')
    expect(field.value).toBe(usual())
    expect(screen.queryByTestId('schedule-missed-note')).not.toBeInTheDocument()
  })
})

describe('Channel content without ?new= (unchanged)', () => {
  it.each(CONTENT_KINDS)('New %s offers the usual Schedule time', async kind => {
    renderAt('/staff/content')
    fireEvent.click(await screen.findByTestId(`new-kind-${kind}`))
    await typeHeadline()
    expect(await openSchedule()).toBe(usual())
    expect(screen.queryByTestId('schedule-missed-note')).not.toBeInTheDocument()
  })

  it('?item= opens the item, with the usual Schedule time', async () => {
    renderAt(`/staff/content?item=${DRAFT_ID}`)
    await screen.findByTestId('content-editor-view')
    expect(await openSchedule()).toBe(usual())
  })

  it('?item= wins over ?new=', async () => {
    renderAt(`/staff/content?item=${DRAFT_ID}&new=forecast&at=${LATER}`)
    await waitFor(() => expect(screen.getByTestId('editor-title')).toHaveTextContent('Edit'))
  })
})

describe('Channel content is not restarted while the parameters it reads are unchanged', () => {
  it.each([
    ['the same URL again', '/staff/content'],
    ['an unrelated parameter', '/staff/content?x=1'],
    ['a zone with no new-draft request', '/staff/content?zone=harbor-point'],
  ])('keeps the editor and the filters through %s', async (_name, url) => {
    const router = renderAt('/staff/content')
    fireEvent.change(await screen.findByTestId('filter-status'), { target: { value: 'draft' } })
    fireEvent.click(screen.getByTestId('new-kind-article'))
    await typeHeadline('Still here')
    const editor = screen.getByTestId('content-editor-view')
    const before = router.state.location.key

    await act(() => router.navigate(url))
    await waitFor(() => expect(router.state.location.key).not.toBe(before))

    expect(screen.getByTestId('content-editor-view')).toBe(editor)
    expect(screen.getByLabelText('Test headline')).toHaveValue('Still here')
    fireEvent.click(screen.getByTestId('editor-back'))
    expect(await screen.findByTestId('filter-status')).toHaveValue('draft')
  })
})

describe('Channel content: a zone beside ?item=', () => {
  it('does not restart the open item', async () => {
    const router = renderAt(`/staff/content?item=${DRAFT_ID}`)
    const editor = await screen.findByTestId('content-editor-view')
    const before = router.state.location.key

    await act(() => router.navigate(`/staff/content?item=${DRAFT_ID}&zone=harbor-point`))
    await waitFor(() => expect(router.state.location.key).not.toBe(before))

    expect(screen.getByTestId('content-editor-view')).toBe(editor)
  })
})

describe('Channel content: the bare URL after a deep link', () => {
  it('keeps the filter and the preview, and the same link again reopens', async () => {
    const router = renderAt(`/staff/content?preview=${DRAFT_ID}`)
    await screen.findByTestId('content-preview-pane')
    fireEvent.change(screen.getByTestId('filter-status'), { target: { value: 'draft' } })

    await act(() => router.navigate('/staff/content'))
    expect(screen.getByTestId('filter-status')).toHaveValue('draft')
    expect(screen.getByTestId('content-preview-pane')).toBeInTheDocument()

    await act(() => router.navigate(`/staff/content?preview=${DRAFT_ID}`))
    await waitFor(() => expect(screen.getByTestId('filter-status')).toHaveValue(''))
    expect(await screen.findByTestId('content-preview-pane')).toBeInTheDocument()
  })
})

describe('Channel content: the same link again after the bare URL', () => {
  const headline = () => screen.getByLabelText<HTMLInputElement>('Test headline').value
  const go = async (router: ReturnType<typeof renderAt>, url: string) => {
    const before = router.state.location.key
    await act(() => router.navigate(url))
    // A dirty draft is saved before the navigation is let through.
    await waitFor(() => expect(router.state.location.key).not.toBe(before))
  }

  it('?new= keeps the editor on the bare URL, then starts a fresh draft', async () => {
    const link = `/staff/content?new=forecast&at=${LATER}`
    const router = renderAt(link)
    await typeHeadline('First draft')
    const editor = screen.getByTestId('content-editor-view')

    await go(router, '/staff/content')
    expect(screen.getByTestId('content-editor-view')).toBe(editor)
    expect(headline()).toBe('First draft')

    await go(router, link)
    await waitFor(() => expect(headline()).toBe(''))
    expect(screen.getByTestId('editor-title')).toHaveTextContent('New forecast')
    await typeHeadline('Second draft')
    expect(await openSchedule()).toBe(local(LATER))
  })

  it('?item= reopens the item', async () => {
    const link = `/staff/content?item=${DRAFT_ID}`
    const router = renderAt(link)
    await screen.findByTestId('content-editor-view')

    await go(router, '/staff/content')
    fireEvent.click(screen.getByTestId('editor-back'))
    await screen.findByTestId('new-group')

    await go(router, link)
    await waitFor(() => expect(screen.getByTestId('editor-title')).toHaveTextContent('Edit'))
  })
})

describe('ScheduleDialog: the asked time under a wall-mirroring clock, and the note', () => {
  const renderDialog = (asked: string) => renderRunSheet(
    <ScheduleDialog
      item={serverItem(DRAFT_ID)}
      ownsDeliveryOptions={false}
      suggestedSeverity={null}
      outletHandle={null}
      defaultScenarioTime={asked}
      onClose={() => undefined}
      onDone={() => undefined}
    />,
  )

  it('keeps an earlier date when the exercise has not started', async () => {
    setExerciseClock({ scenarioNow: () => new Date(now), mirrorsWallClock: true })
    renderDialog(EARLIER)
    const field = await screen.findByTestId<HTMLInputElement>('schedule-time')
    expect(field.value).toBe(local(EARLIER))
    expect(screen.queryByTestId('schedule-missed-note')).not.toBeInTheDocument()
    expect(screen.getByTestId('schedule-dialog-confirm')).toBeEnabled()
    // Another past time typed by hand is still refused, as before.
    fireEvent.change(field, { target: { value: '2001-01-01T00:00' } })
    expect(screen.getByTestId('schedule-dialog-confirm')).toBeDisabled()
  })

  it('describes the field with the note, and with its own error too', async () => {
    renderDialog(EARLIER)
    const field = await screen.findByTestId('schedule-time')
    expect(screen.getByTestId('schedule-missed-note')).toBeVisible()
    expect(field).toHaveAccessibleDescription(/has already passed, so the usual time/)
    fireEvent.change(field, { target: { value: '' } })
    expect(field).toHaveAccessibleDescription(/usual time.*Choose a scenario date and time/)
  })
})

describe('Channel content follows a parameter change on the same route', () => {
  it('list to item, item to new draft, to another time, and back', async () => {
    const router = renderAt('/staff/content')
    await screen.findByTestId('new-group')

    await act(() => router.navigate(`/staff/content?item=${DRAFT_ID}`))
    await waitFor(() => expect(screen.getByTestId('editor-title')).toHaveTextContent('Edit'))

    await act(() => router.navigate(`/staff/content?new=forecast&at=${LATER}`))
    await waitFor(() => expect(screen.getByTestId('editor-title')).toHaveTextContent('New forecast'))

    await act(() => router.navigate(`/staff/content?new=forecast&at=${LATEST}`))
    await typeHeadline()
    expect(await openSchedule()).toBe(local(LATEST))
    closeSchedule()

    await act(() => router.navigate(`/staff/content?preview=${DRAFT_ID}`))
    expect(await screen.findByTestId('content-preview-pane')).toBeInTheDocument()

    await act(() => router.navigate(-1))
    await waitFor(() => expect(screen.getByTestId('editor-title')).toHaveTextContent('New forecast'))
  })

  it('a passed time on arrival still opens the draft', async () => {
    renderAt(`/staff/content?new=forecast&at=${EARLIER}`)
    await typeHeadline()
    expect(await openSchedule()).toBe(usual())
    expect(screen.getByTestId('schedule-missed-note')).toBeInTheDocument()
  })
})

describe('Channel content without ?new=, with the real editors', () => {
  it('New article offers the usual Schedule time and no note', async () => {
    installProseMirrorPolyfills()
    resetContentKindEditorsForTests()
    await vi.importActual('./editors')
    renderAt('/staff/content')
    fireEvent.click(await screen.findByTestId('new-kind-article'))
    await screen.findByTestId('article-editor')
    await waitFor(() => expect(screen.getByTestId<HTMLSelectElement>('shell-outlet').value).not.toBe(''))
    fireEvent.change(screen.getByRole('textbox', { name: /^Headline/ }), { target: { value: 'Real' } })
    const body = await editorOf()
    inEditor(() => { body.commands.setContent('<p>A story.</p>', { emitUpdate: true }) })
    expect(await openSchedule()).toBe(usual())
    expect(screen.queryByTestId('schedule-missed-note')).not.toBeInTheDocument()
  }, 20000)
})
