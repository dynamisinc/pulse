/**
 * Weather story 12, "Add item at…" on the timeline: who is offered it, and that it leads to a new
 * draft in Channel content through the real route and the real weather editors.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { resetExerciseClock, setExerciseClock } from '@/core/clock'
import { ContentAuthoringRoute } from '@/features/controller/content/ContentAuthoringRoute'
import { resetContentMock } from '@/features/controller/content/contentMock'
import { instantToZonedLocal } from '@/features/controller/content/zonedTime'
import { renderRunSheet } from '@/features/controller/runSheet/runSheetTestHarness'
import { seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import {
  FakeConnection,
  manualFrames,
} from '@/features/channels/data/dataTestUtils'
import { hideChannels, resetOfferedFeatures, setScheduledPublishOffered } from '@/test/offeredFeatures'
import type { WeatherTimelineItemDto } from '../../contract/timeline'
import { fetchWeatherTimeline } from './weatherTimelineService'
import { WeatherTimelinePanel } from './WeatherTimelinePanel'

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
vi.mock('./weatherTimelineService', () => ({ fetchWeatherTimeline: vi.fn() }))

const read = vi.mocked(fetchWeatherTimeline)
const NOW = '2026-12-02T15:00:00Z'

const ITEM: WeatherTimelineItemDto = {
  id: '00000000-0000-4000-8000-000000000001',
  kind: 'weather_product',
  productType: 'warning',
  hazard: 'tornado',
  action: 'new',
  zones: ['kestrel-county-north', 'harbor-point'],
  headline: 'Item 1',
  status: 'published',
  scenarioTime: '2026-12-02T14:00:00Z',
  state: 'active',
  supersedesContentId: null,
  supersededBy: null,
  lastError: null,
  flags: [],
}

const serve = (items: WeatherTimelineItemDto[]) =>
  read.mockResolvedValue({ nowScenarioTime: NOW, nowWallClock: NOW, truncated: false, items })

function Where() {
  const location = useLocation()
  return <div data-testid="where">{location.pathname + location.search}</div>
}

function renderPanel() {
  const connection = new FakeConnection()
  return renderRunSheet(
    <MemoryRouter initialEntries={['/staff/weather-timeline']}>
      <Routes>
        <Route
          path="/staff/weather-timeline"
          element={(
            <WeatherTimelinePanel
              stream={{ connection, scheduleFrame: manualFrames().scheduleFrame }}
            />
          )}
        />
        <Route path="/staff/content" element={<ContentAuthoringRoute />} />
      </Routes>
      <Where />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  access.canControl = true
  resetOfferedFeatures()
  resetContentMock()
  setExerciseClock({ scenarioNow: () => new Date(NOW) })
  read.mockReset()
  serve([ITEM])
})

afterEach(() => resetExerciseClock())

const harbor = () => screen.findByRole('region', { name: 'Harbor Point' })
const openFrom = async () => {
  fireEvent.click(within(await harbor()).getByTestId('timeline-add'))
  return screen.findByTestId('add-item-dialog')
}
const zoneOfField = () => /scenario time, ([^)]+)\)/.exec(
  screen.getByTestId('add-item-time').closest('.MuiFormControl-root')?.textContent ?? '',
)?.[1] ?? ''

describe('Add item at…: who is offered it', () => {
  it('offers it to a controller on every zone group', async () => {
    renderPanel()
    await harbor()
    expect(screen.getAllByTestId('timeline-add')).toHaveLength(2)
    expect(screen.getByRole('button', { name: 'Add item at… (Harbor Point)' })).toBeInTheDocument()
  })

  it('offers it on an empty list too', async () => {
    serve([])
    renderPanel()
    await screen.findByTestId('timeline-empty')
    expect(screen.getByTestId('timeline-add')).toBeInTheDocument()
  })

  it('offers nothing to a read-only role (evaluator, planner)', async () => {
    access.canControl = false
    renderPanel()
    await harbor()
    expect(screen.queryByTestId('timeline-add')).not.toBeInTheDocument()
  })

  it('offers nothing where Schedule is switched off', async () => {
    setScheduledPublishOffered(false)
    renderPanel()
    await harbor()
    expect(screen.queryByTestId('timeline-add')).not.toBeInTheDocument()
  })
})

describe('Add item at…: no kind to open', () => {
  it('offers nothing when the weather kinds are not offered', async () => {
    hideChannels('weather')
    renderPanel()
    await harbor()
    expect(screen.queryByTestId('timeline-add')).not.toBeInTheDocument()
  })
})

describe('Add item at…: the dialog and the link', () => {
  it('starts ten minutes ahead, carries kind and scenario time, and opens that draft', async () => {
    renderPanel()
    const dialog = await openFrom()
    const zone = zoneOfField()
    expect(screen.getByTestId<HTMLInputElement>('add-item-time').value)
      .toBe(instantToZonedLocal(new Date('2026-12-02T15:10:00Z'), zone))
    fireEvent.change(screen.getByTestId('add-item-kind'), { target: { value: 'forecast' } })
    fireEvent.change(screen.getByTestId('add-item-time'), {
      target: { value: instantToZonedLocal(new Date('2026-12-03T12:00:00Z'), zone) },
    })
    expect(await seriousAxeViolations(dialog)).toEqual([])
    fireEvent.click(screen.getByTestId('add-item-dialog-confirm'))
    expect(screen.getByTestId('where').textContent)
      .toBe('/staff/content?new=forecast&at=2026-12-03T12%3A00%3A00.000Z&zone=harbor-point')
    expect(await screen.findByTestId('forecast-editor')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId<HTMLSelectElement>('forecast-zone').value)
      .toBe('harbor-point'))
  })

  it('opens a weather product draft by default', async () => {
    renderPanel()
    await openFrom()
    fireEvent.click(screen.getByTestId('add-item-dialog-confirm'))
    expect(screen.getByTestId('where').textContent).toContain('new=weather_product&at=')
    expect(await screen.findByTestId('product-editor')).toBeInTheDocument()
  })

  it.each([
    ['the "No zone" group', [{ ...ITEM, zones: [] }]],
    ['the empty list', []],
  ])('carries no zone from %s', async (_name, items) => {
    serve(items)
    renderPanel()
    fireEvent.click(await screen.findByTestId('timeline-add'))
    fireEvent.click(await screen.findByTestId('add-item-dialog-confirm'))
    const where = screen.getByTestId('where').textContent
    expect(where).toContain('new=weather_product&at=')
    expect(where).not.toContain('zone=')
  })

  it('"Now" fills the panel\'s scenario now, not a wall-mirroring clock', async () => {
    setExerciseClock({
      scenarioNow: () => new Date('2030-01-01T00:00:00Z'),
      mirrorsWallClock: true,
    })
    renderPanel()
    await openFrom()
    fireEvent.click(screen.getByTestId('add-item-time-now'))
    expect(screen.getByTestId<HTMLInputElement>('add-item-time').value)
      .toBe(instantToZonedLocal(new Date(NOW), zoneOfField()))
  })

  it('has no "Now" before the clock starts', async () => {
    read.mockResolvedValue({
      nowScenarioTime: null, nowWallClock: NOW, truncated: false, items: [ITEM],
    })
    renderPanel()
    await openFrom()
    expect(screen.getByTestId<HTMLInputElement>('add-item-time').value).toBe('')
    expect(screen.queryByTestId('add-item-time-now')).not.toBeInTheDocument()
  })

  it('promises no fallback while the clock only mirrors the wall clock', async () => {
    setExerciseClock({ scenarioNow: () => new Date(NOW), mirrorsWallClock: true })
    renderPanel()
    await openFrom()
    fireEvent.change(screen.getByTestId('add-item-time'), { target: { value: '2001-01-01T00:00' } })
    const note = screen.getByTestId('add-item-past')
    expect(note).toHaveTextContent('already passed. Schedule may refuse it.')
    expect(note).not.toHaveTextContent('usual time')
  })

  it('needs a time, says so when it has passed, and Cancel goes nowhere', async () => {
    renderPanel()
    await openFrom()
    fireEvent.change(screen.getByTestId('add-item-time'), { target: { value: '' } })
    expect(screen.getByTestId('add-item-dialog-confirm')).toBeDisabled()
    // The live region is there before it has anything to say.
    const note = screen.getByTestId('add-item-past')
    expect(note).toBeEmptyDOMElement()
    fireEvent.change(screen.getByTestId('add-item-time'), { target: { value: '2001-01-01T00:00' } })
    expect(screen.getByTestId('add-item-past')).toBe(note)
    expect(screen.getByTestId('add-item-past')).toHaveTextContent('will offer its usual time')
    fireEvent.click(screen.getByTestId('add-item-dialog-cancel'))
    expect(screen.queryByTestId('add-item-dialog')).not.toBeInTheDocument()
    expect(screen.getByTestId('where').textContent).toBe('/staff/weather-timeline')
  })
})
