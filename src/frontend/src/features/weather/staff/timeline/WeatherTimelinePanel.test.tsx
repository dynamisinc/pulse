/**
 * Weather story 12: the staff timeline panel over a controlled timeline read (the service module is
 * stubbed) and the real staff zone read from the weather mock.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { HubConnectionState } from '@/core/realtime/connection'
import {
  resetExerciseClock,
  serverExerciseClock,
  setExerciseClock,
} from '@/core/clock'
import {
  FakeConnection,
  manualFrames,
  retractedFrame,
  revisedFrame,
  summary,
} from '@/features/channels/data/dataTestUtils'
import { seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import { contentMockControls, resetContentMock } from '@/features/controller/content/contentMock'
import { CONTENT_POLL_MS } from '@/features/controller/content/useContentData'
import { pausableExerciseClock } from '@/features/controller/services/pausableExerciseClock'
import { renderRunSheet } from '@/features/controller/runSheet/runSheetTestHarness'
import type { WeatherTimelineDto, WeatherTimelineItemDto } from '../../contract/timeline'
import * as staffZones from '../services/staffZones'
import { fetchWeatherTimeline } from './weatherTimelineService'
import { MOCK_TIMELINE_WARNING_ID, readMockWeatherTimeline } from './weatherTimelineMock'
import { WeatherTimelinePanel } from './WeatherTimelinePanel'

const access = vi.hoisted(() => ({ canControl: true }))
vi.mock('@/features/controller/access/useCanControl', async importOriginal => ({
  ...(await importOriginal<object>()),
  useCanControl: () => access.canControl,
  useCanWriteChannelContent: () => access.canControl,
  useCanEditContent: () => access.canControl,
  useCanStaffPost: () => access.canControl,
  useCanStaffPin: () => access.canControl,
}))
vi.mock('./weatherTimelineService', () => ({ fetchWeatherTimeline: vi.fn() }))

const read = vi.mocked(fetchWeatherTimeline)
const NOW = '2026-12-02T15:00:00Z'
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

function row(n: number, over: Partial<WeatherTimelineItemDto> = {}): WeatherTimelineItemDto {
  return {
    id: uuid(n),
    kind: 'weather_product',
    productType: 'warning',
    hazard: 'tornado',
    action: 'new',
    zones: ['kestrel-county-north'],
    headline: `Item ${n}`,
    status: 'published',
    scenarioTime: '2026-12-02T14:00:00Z',
    state: 'active',
    supersedesContentId: null,
    supersededBy: null,
    lastError: null,
    flags: [],
    ...over,
  }
}

function timeline(over: Partial<WeatherTimelineDto> = {}): WeatherTimelineDto {
  return { nowScenarioTime: NOW, nowWallClock: NOW, truncated: false, items: [], ...over }
}

const ITEMS = [
  row(1, {
    zones: ['kestrel-county-north', 'harbor-point'],
    flags: ['manual', 'ahead_of_clock', 'disabled_outlet'],
    supersededBy: { id: uuid(2), action: 'upgrade' },
  }),
  row(2, { headline: 'Item 2', scenarioTime: '2026-12-02T14:30:00Z' }),
  row(3, {
    kind: 'forecast', productType: null, hazard: null, action: null, state: null,
    status: 'scheduled', scenarioTime: '2026-12-02T16:00:00Z',
  }),
  row(4, {
    zones: [], status: 'draft', state: null, scenarioTime: null,
    lastError: 'Scheduled publish for 2026-12-02T13:00:00Z was refused: The outlet is closed.',
  }),
]

function Where() {
  const location = useLocation()
  return <div data-testid="where">{location.pathname + location.search}</div>
}

let connection: FakeConnection
let frames: ReturnType<typeof manualFrames>

function renderPanel() {
  return renderRunSheet(
    <MemoryRouter>
      <WeatherTimelinePanel stream={{ connection, scheduleFrame: frames.scheduleFrame }} />
      <Where />
    </MemoryRouter>,
  )
}

const zoneRows = (name: string) =>
  within(screen.getByRole('region', { name })).getAllByTestId('timeline-headline')
    .map(node => node.textContent)

/** The zone's list in order: headlines, with "NOW" where the divider sits. */
const listOrder = (name: string) =>
  Array.from(within(screen.getByRole('region', { name })).getByRole('list').children)
    .map(li => li.getAttribute('data-testid') === 'timeline-now'
      ? 'NOW'
      : within(li as HTMLElement).getByTestId('timeline-headline').textContent)

beforeEach(() => {
  access.canControl = true
  connection = new FakeConnection()
  frames = manualFrames()
  resetContentMock()
  setExerciseClock({ scenarioNow: () => new Date(NOW) })
  read.mockReset()
  read.mockResolvedValue(timeline({ items: ITEMS }))
})

afterEach(() => {
  vi.useRealTimers()
  pausableExerciseClock.resume()
  serverExerciseClock.reset()
  resetExerciseClock()
})

describe('WeatherTimelinePanel: list', () => {
  it('groups by zone in zone order, repeats multi-zone items, keeps server order', async () => {
    renderPanel()
    await screen.findByRole('region', { name: 'Harbor Point' })
    expect(screen.getAllByRole('heading', { level: 2 }).map(h => h.textContent))
      .toEqual(['Northern Kestrel County', 'Harbor Point', 'No zone'])
    expect(zoneRows('Northern Kestrel County')).toEqual(['Item 1', 'Item 2', 'Item 3'])
    expect(zoneRows('Harbor Point')).toEqual(['Item 1'])
    expect(zoneRows('No zone')).toEqual(['Item 4'])
  })

  it('places the Now divider at scenario now, and untimed items after it', async () => {
    renderPanel()
    await screen.findByRole('region', { name: 'Harbor Point' })
    expect(listOrder('Northern Kestrel County')).toEqual(['Item 1', 'Item 2', 'NOW', 'Item 3'])
    expect(listOrder('Harbor Point')).toEqual(['Item 1', 'NOW'])
    expect(listOrder('No zone')).toEqual(['NOW', 'Item 4'])
  })

  it('says type, state, supersession, flags and the publish error in words', async () => {
    renderPanel()
    const north = await screen.findByRole('region', { name: 'Northern Kestrel County' })
    const text = north.textContent ?? ''
    for (const words of [
      'Warning', 'Tornado', 'On site: Active', 'Published', 'Scheduled', 'Forecast',
      'Superseded by an upgrade: “Item 2”', 'Published by hand',
      'Ahead of the scenario clock', 'Outlet is off', 'Scenario', 'Wall',
    ]) expect(text).toContain(words)
    const error = screen.getByTestId('timeline-last-error').textContent ?? ''
    expect(error).toContain('Didn\'t publish.')
    expect(error).toContain('The outlet is closed.')
    expect(screen.getByTestId('timeline-untimed').textContent).toBe('No time set')
  })

  it('says older items are left out only when truncated', async () => {
    read.mockResolvedValue(timeline({ items: ITEMS, truncated: true }))
    renderPanel()
    expect(await screen.findByTestId('timeline-truncated')).toHaveTextContent('left out')
  })

  it('has no truncation note otherwise, and says when the list is empty', async () => {
    read.mockResolvedValue(timeline())
    renderPanel()
    expect(await screen.findByTestId('timeline-empty')).toBeInTheDocument()
    expect(screen.queryByTestId('timeline-truncated')).not.toBeInTheDocument()
  })

  it('fails with words and a retry when the read fails', async () => {
    read.mockRejectedValue(new Error('down'))
    renderPanel()
    expect(await screen.findByTestId('timeline-error')).toHaveTextContent('could not be loaded')
  })
})

describe('WeatherTimelinePanel: clock', () => {
  it('has no divider and says so when the clock has not started', async () => {
    read.mockResolvedValue(timeline({ items: ITEMS, nowScenarioTime: null }))
    renderPanel()
    expect(await screen.findByTestId('timeline-not-started'))
      .toHaveTextContent('has not started')
    await screen.findByRole('region', { name: 'Harbor Point' })
    expect(screen.queryByTestId('timeline-now')).not.toBeInTheDocument()
  })

  it('says "Clock frozen" and follows a resume', async () => {
    setExerciseClock(serverExerciseClock)
    serverExerciseClock.apply({ started: true, frozen: true, scenarioTime: NOW, serverTime: NOW })
    renderPanel()
    expect(await screen.findByTestId('timeline-frozen')).toHaveTextContent('Clock frozen')
    act(() => {
      serverExerciseClock.apply({
        started: true, frozen: false, scenarioTime: NOW, serverTime: NOW,
      })
    })
    expect(screen.queryByTestId('timeline-frozen')).not.toBeInTheDocument()
  })

  it('moves the divider on a clock jump and re-reads', async () => {
    setExerciseClock(serverExerciseClock)
    serverExerciseClock.apply({ started: true, frozen: true, scenarioTime: NOW, serverTime: NOW })
    renderPanel()
    await screen.findByRole('region', { name: 'Harbor Point' })
    const before = read.mock.calls.length
    act(() => {
      serverExerciseClock.apply({
        started: true, frozen: true, scenarioTime: '2026-12-02T17:00:00Z', serverTime: NOW,
      })
    })
    expect(listOrder('Northern Kestrel County')).toEqual(['Item 1', 'Item 2', 'Item 3', 'NOW'])
    await waitFor(() => expect(read.mock.calls.length).toBeGreaterThan(before))
  })
})

describe('WeatherTimelinePanel: clock sources', () => {
  it('uses the response\'s scenario now, never a wall-mirroring clock', async () => {
    setExerciseClock({
      scenarioNow: () => new Date('2030-01-01T00:00:00Z'),
      mirrorsWallClock: true,
    })
    renderPanel()
    await screen.findByRole('region', { name: 'Harbor Point' })
    expect(listOrder('Northern Kestrel County')).toEqual(['Item 1', 'Item 2', 'NOW', 'Item 3'])
    expect(screen.getAllByTestId('timeline-now')[0]).not.toHaveTextContent('2030')
  })

  it('says "Clock frozen" under the mock pausable clock', async () => {
    setExerciseClock(pausableExerciseClock)
    renderPanel()
    await screen.findByRole('region', { name: 'Harbor Point' })
    expect(screen.queryByTestId('timeline-frozen')).not.toBeInTheDocument()
    act(() => pausableExerciseClock.freeze())
    expect(screen.getByTestId('timeline-frozen')).toHaveTextContent('Clock frozen')
  })
})

describe('WeatherTimelinePanel: refresh', () => {
  const item = { id: uuid(1), channelId: 'weather', permalink: '/weather/weather-desk/a' } as const

  it.each([
    ['a revise', () => connection.emit('ContentRevised', revisedFrame(item))],
    ['a retraction', () => connection.emit('ContentRetracted', retractedFrame(item))],
    ['a hub resync', () => {
      connection.setState(HubConnectionState.Reconnecting)
      connection.setState(HubConnectionState.Connected)
    }],
  ])('re-reads after %s', async (_name, happen) => {
    renderPanel()
    await screen.findByRole('region', { name: 'Harbor Point' })
    const before = read.mock.calls.length
    act(() => {
      happen()
      frames.tick()
    })
    // Well inside one poll, so it is the stream that re-read.
    await waitFor(() => expect(read.mock.calls.length).toBeGreaterThan(before), {
      timeout: CONTENT_POLL_MS / 2,
    })
  })

  it('keeps the list and focus while a failed zone read is retried', async () => {
    const zoneRead = vi.spyOn(staffZones, 'fetchStaffZones').mockRejectedValue(new Error('down'))
    const { queryClient } = renderPanel()
    // Zones unread: the groups are named by slug.
    const north = await screen.findByRole('region', { name: 'kestrel-county-north' })
    const focused = within(north).getAllByTestId('timeline-row')[1] as HTMLElement
    focused.focus()
    zoneRead.mockReturnValue(new Promise(() => {}))
    const calls = zoneRead.mock.calls.length
    await act(async () => {
      void queryClient.refetchQueries({
        predicate: query => query.queryKey.includes('staff-zones'),
      })
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(zoneRead.mock.calls.length).toBeGreaterThan(calls)
    expect(screen.queryByText('Loading zones…')).not.toBeInTheDocument()
    expect(focused).toHaveFocus()
    zoneRead.mockRestore()
  })

  it('picks up a change that sends no frame within one poll', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    renderPanel()
    await screen.findByRole('region', { name: 'Harbor Point' })
    read.mockResolvedValue(timeline({ items: [...ITEMS, row(9, { status: 'draft', state: null })] }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CONTENT_POLL_MS)
    })
    expect(await screen.findAllByText('Item 9')).not.toHaveLength(0)
  })
})

describe('WeatherTimelinePanel: open, follow up and roles', () => {
  it('opens the editor link for a controller, by click and by Enter; arrows move', async () => {
    renderPanel()
    const north = await screen.findByRole('region', { name: 'Northern Kestrel County' })
    const rows = within(north).getAllByTestId('timeline-row')
    rows[0]?.focus()
    fireEvent.keyDown(rows[0] as HTMLElement, { key: 'ArrowDown' })
    expect(rows[1]).toHaveFocus()
    fireEvent.keyDown(rows[1] as HTMLElement, { key: 'Enter' })
    expect(screen.getByTestId('where').textContent).toBe(`/staff/content?item=${uuid(2)}`)
    fireEvent.click(within(rows[2] as HTMLElement).getByTestId('timeline-open'))
    expect(screen.getByTestId('where').textContent).toBe(`/staff/content?item=${uuid(3)}`)
    expect(screen.getByTestId('timeline-hints')).toHaveTextContent('Enter')
  })

  it('gives a read-only role the preview link and no mutating control', async () => {
    access.canControl = false
    renderPanel()
    const north = await screen.findByRole('region', { name: 'Northern Kestrel County' })
    expect(screen.queryByTestId('timeline-follow-up')).not.toBeInTheDocument()
    expect(screen.getAllByRole('button').every(b => b.textContent === 'Preview')).toBe(true)
    fireEvent.click(within(north).getAllByTestId('timeline-open')[0] as HTMLElement)
    expect(screen.getByTestId('where').textContent).toBe(`/staff/content?preview=${uuid(1)}`)
  })

  it('offers follow-ups on a published product and opens the created draft', async () => {
    // A real item in the content mock, so story 11's actions and helper run for real.
    const live = await readMockWeatherTimeline()
    const warning = live.items.find(item => item.id === MOCK_TIMELINE_WARNING_ID)
    if (!warning) throw new Error('no mock warning')
    read.mockResolvedValue(timeline({ items: [warning] }))
    setExerciseClock({ scenarioNow: () => new Date(live.nowScenarioTime ?? NOW) })
    renderPanel()
    const region = await screen.findByRole('region', { name: 'Harbor Point' })
    fireEvent.click(within(region).getByTestId('timeline-follow-up'))
    fireEvent.click(await within(region).findByTestId('follow-up-cancel'))
    // The timeline's own next step, not the editor's "Back to list".
    await waitFor(() => expect(within(region).getByTestId('weather-follow-up-status'))
      .toHaveTextContent('Select Open draft, then publish it.'))
    expect(region).not.toHaveTextContent('Back to list')
    fireEvent.click(await within(region).findByTestId('timeline-open-draft'))
    const draft = contentMockControls.snapshot()
      .find(item => item.payload.supersedesContentId === MOCK_TIMELINE_WARNING_ID)
    expect(draft?.status).toBe('draft')
    expect(screen.getByTestId('where').textContent).toBe(`/staff/content?item=${draft?.id}`)
  })
})

// This file never loads the content route, as on a fresh visit to the timeline.
describe('WeatherTimelinePanel: add item kinds', () => {
  it('offers both weather kinds without Channel content having loaded', async () => {
    renderPanel()
    const north = await screen.findByRole('region', { name: 'Northern Kestrel County' })
    fireEvent.click(within(north).getByTestId('timeline-add'))
    const kind = await screen.findByTestId<HTMLSelectElement>('add-item-kind')
    expect(Array.from(kind.options).map(option => option.value))
      .toEqual(['weather_product', 'forecast'])
  })
})

describe('WeatherTimelinePanel: live and access', () => {
  const published = () => summary({
    channelId: 'weather',
    kind: 'weather_product',
    outlet: {
      id: 'o-w', channelId: 'weather', slug: 'weather-desk', name: 'Weather', skinKey: 'weather-desk',
    },
  })

  it('announces publishes once, coalesced, in one polite region, and keeps focus', async () => {
    renderPanel()
    const north = await screen.findByRole('region', { name: 'Northern Kestrel County' })
    const focused = within(north).getAllByTestId('timeline-row')[1] as HTMLElement
    focused.focus()
    const announcer = screen.getByTestId('timeline-announcer')
    expect(announcer).toHaveAttribute('aria-live', 'polite')
    read.mockResolvedValue(timeline({ items: [row(9), ...ITEMS] }))
    vi.useFakeTimers({ shouldAdvanceTime: true })
    act(() => {
      connection.emit('ContentPublished', published())
      frames.tick()
    })
    expect(announcer).toHaveTextContent('1 new weather item published')
    act(() => {
      connection.emit('ContentPublished', published())
      frames.tick()
      connection.emit('ContentPublished', published())
      frames.tick()
    })
    expect(announcer).toHaveTextContent('1 new weather item published')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000)
    })
    expect(announcer).toHaveTextContent('2 new weather items published')
    expect(await screen.findAllByText('Item 9')).not.toHaveLength(0)
    expect(focused).toHaveFocus()
  })

  it('has no serious axe violations', async () => {
    const { container } = renderPanel()
    await screen.findByRole('region', { name: 'Harbor Point' })
    expect(await seriousAxeViolations(container)).toEqual([])
  })
})
