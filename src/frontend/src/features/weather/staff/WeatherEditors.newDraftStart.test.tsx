/**
 * Weather story 12, "Add item at…": `?new=…&zone={slug}` starts the new draft on that zone, through
 * the real route, shell and weather editors. The slug is untrusted: anything not in the exercise's
 * own zone list is dropped in silence (XC-001). Opening the link saves nothing.
 *
 * The staff zone read is replaced so a test can choose the list, fail it, or hold it back.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, renderHook, screen, waitFor } from '@testing-library/react'
import { QueryClient } from '@tanstack/react-query'
import { RouterProvider, createMemoryRouter } from 'react-router-dom'
import { resetExerciseClock, setExerciseClock } from '@/core/clock'
import { api } from '@/core/services/api'
import { ContentAuthoringRoute } from '@/features/controller/content/ContentAuthoringRoute'
import { contentMockControls, resetContentMock } from '@/features/controller/content/contentMock'
import { toWriteRequest } from '@/features/controller/content/draftModel'
import {
  makeQueryClient,
  renderRunSheet,
} from '@/features/controller/runSheet/runSheetTestHarness'
import type { WeatherZoneDto } from '../contract'
import { weatherReadKey } from '../hooks/weatherQueryKeys'
import { useStartingZone } from './hooks/useStartingZone'
import type { UseStaffZonesResult } from './hooks/useStaffZones'
import { validateForecast } from './model/forecastModel'
import { fetchStaffZones } from './services/staffZones'

vi.mock('@/core/config/offeredFeatures', async () =>
  (await import('@/test/offeredFeatures')).offeredFeaturesMock())
vi.mock('@/features/controller/access/useCanControl', async importOriginal => ({
  ...(await importOriginal<object>()),
  useCanControl: () => true,
  useCanWriteChannelContent: () => true,
  useCanEditContent: () => true,
  useCanStaffPost: () => true,
  useCanStaffPin: () => true,
}))
vi.mock('@/features/staffShell/StaffShellFrame', () => ({
  StaffShellFrame: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}))
vi.mock('./services/staffZones', () => ({ fetchStaffZones: vi.fn() }))

const zones = vi.mocked(fetchStaffZones)
const zone = (slug: string, name: string): WeatherZoneDto =>
  ({ slug, name, kind: 'county', isDefault: false })
const MINE = [zone('north-county', 'North County'), zone('harbor-point', 'Harbor Point')]
const AT = '2026-12-04T18:30:00.000Z'
const KINDS = ['weather_product', 'forecast'] as const
/** The mock session's exercise (`core/auth/mockSession.ts`). */
const SESSION_EXERCISE = 'ex-mock-0001'

const requested: string[] = []
let interceptor = 0

beforeEach(() => {
  setExerciseClock({ scenarioNow: () => new Date('2026-12-02T15:00:00Z') })
  resetContentMock()
  zones.mockReset()
  zones.mockResolvedValue(MINE)
  requested.length = 0
  interceptor = api.interceptors.request.use(config => {
    requested.push(`${config.url ?? ''} ${JSON.stringify(config.params ?? {})}`)
    return config
  })
})

afterEach(() => {
  api.interceptors.request.eject(interceptor)
  resetExerciseClock()
})

function renderAt(url: string, client: QueryClient = makeQueryClient()) {
  const router = createMemoryRouter(
    [{ path: '/staff/content', element: <ContentAuthoringRoute /> }],
    { initialEntries: [url] },
  )
  const view = renderRunSheet(<RouterProvider router={router} />, client)
  return { router, view }
}
const link = (kind: string, slug?: string) =>
  `/staff/content?new=${kind}&at=${AT}${slug === undefined ? '' : `&zone=${slug}`}`

const count = () => contentMockControls.snapshot().length
const created = (headline: string) =>
  contentMockControls.snapshot().find(item => item.headline === headline)
const saveState = () => screen.getByTestId('content-editor-view').textContent ?? ''
const forecastZone = () => screen.getByTestId<HTMLSelectElement>('forecast-zone')
const forecastHeadline = () => screen.getByTestId<HTMLInputElement>('forecast-headline').value
const box = (slug: string) => screen.getByTestId<HTMLInputElement>(`zone-${slug}`)
/** The editor is up, its outlet and zone list have arrived. */
async function settled(kind: (typeof KINDS)[number]) {
  await waitFor(() => expect(screen.getByTestId<HTMLSelectElement>('shell-outlet').value).not.toBe(''))
  if (kind === 'forecast') await waitFor(() => expect(forecastZone().options.length).toBeGreaterThan(1))
  else await screen.findByTestId('zone-north-county')
}
/** Longer than the autosave delay. */
const pastAutosave = () => new Promise(resolve => setTimeout(resolve, 1600))

describe('a zone the exercise lists', () => {
  it('is checked on a new product, and opening saves nothing', async () => {
    const before = count()
    renderAt(link('weather_product', 'harbor-point'))
    await settled('weather_product')
    await waitFor(() => expect(box('harbor-point').checked).toBe(true))
    expect(box('north-county').checked).toBe(false)
    await pastAutosave()
    expect(saveState()).toContain('No changes yet')
    fireEvent.click(screen.getByTestId('editor-back'))
    await screen.findByTestId('new-group')
    expect(count()).toBe(before)
  })

  it('is chosen on a new forecast with its headline, and opening saves nothing', async () => {
    const before = count()
    renderAt(link('forecast', 'harbor-point'))
    await settled('forecast')
    await waitFor(() => expect(forecastZone().value).toBe('harbor-point'))
    expect(forecastHeadline()).toBe('Forecast for Harbor Point')
    await pastAutosave()
    expect(saveState()).toContain('No changes yet')
    fireEvent.click(screen.getByTestId('editor-back'))
    await screen.findByTestId('new-group')
    expect(count()).toBe(before)
  })

  it('is saved with a product once the controller types', async () => {
    const before = count()
    renderAt(link('weather_product', 'harbor-point'))
    await settled('weather_product')
    await waitFor(() => expect(box('harbor-point').checked).toBe(true))
    fireEvent.change(screen.getByTestId('product-headline'), { target: { value: 'Wind' } })
    await waitFor(() => expect(count()).toBe(before + 1), { timeout: 4000 })
    expect(created('Wind')?.payload.zoneSlugs).toEqual(['harbor-point'])
  })

  it('is saved with a forecast by Save draft alone', async () => {
    const before = count()
    renderAt(link('forecast', 'harbor-point'))
    await settled('forecast')
    await waitFor(() => expect(forecastZone().value).toBe('harbor-point'))
    fireEvent.click(screen.getByTestId('action-save'))
    await waitFor(() => expect(count()).toBe(before + 1))
    expect(created('Forecast for Harbor Point')?.payload.zoneSlug).toBe('harbor-point')
  })

  it('is still saved when the zone list arrives after the draft was first saved', async () => {
    let arrive: (list: readonly WeatherZoneDto[]) => void = () => undefined
    zones.mockReturnValue(new Promise(resolve => { arrive = resolve }))
    const before = count()
    renderAt(link('forecast', 'harbor-point'))
    await waitFor(() => expect(screen.getByTestId<HTMLSelectElement>('shell-outlet').value).not.toBe(''))
    fireEvent.change(screen.getByTestId('forecast-headline'), { target: { value: 'Early' } })
    await waitFor(() => expect(count()).toBe(before + 1), { timeout: 4000 })
    arrive(MINE)
    await waitFor(() => expect(created('Early')?.payload.zoneSlug).toBe('harbor-point'), { timeout: 4000 })
    expect(forecastHeadline()).toBe('Early')
  }, 15000)

  it('goes into the draft that Schedule creates from an untouched link', async () => {
    renderAt(link('forecast', 'harbor-point'))
    await settled('forecast')
    await waitFor(() => expect(forecastZone().value).toBe('harbor-point'))
    fireEvent.click(screen.getByTestId('action-schedule'))
    await waitFor(() => expect(created('Forecast for Harbor Point')).toBeDefined())
    const saved = created('Forecast for Harbor Point')
    if (saved === undefined) throw new Error('not created')
    expect(saved.payload.zoneSlug).toBe('harbor-point')
    // The other fields are still empty, so readiness refuses, but not over the zone.
    const problems = validateForecast(
      toWriteRequest(saved),
      { knownZoneSlugs: MINE.map(entry => entry.slug) },
    )
    expect(problems.map(problem => problem.field)).not.toContain('zone')
    expect(problems.length).toBeGreaterThan(0)
  })

  it.each(KINDS)('does not override a choice the controller made on a %s first', async kind => {
    let arrive: (list: readonly WeatherZoneDto[]) => void = () => undefined
    zones.mockReturnValue(new Promise(resolve => { arrive = resolve }))
    const client = makeQueryClient()
    client.setQueryData([...weatherReadKey(SESSION_EXERCISE), 'staff-zones'], MINE)
    renderAt(link(kind, 'harbor-point'), client)
    await settled(kind)
    if (kind === 'forecast') {
      fireEvent.change(forecastZone(), { target: { value: 'north-county' } })
      fireEvent.change(forecastZone(), { target: { value: '' } })
    } else {
      fireEvent.click(box('north-county'))
      fireEvent.click(box('north-county'))
    }
    arrive(MINE)
    await waitFor(() => expect(client.isFetching()).toBe(0))
    if (kind === 'forecast') expect(forecastZone().value).toBe('')
    else for (const entry of MINE) expect(box(entry.slug).checked).toBe(false)
  })

  it('can be cleared or changed, and a refetch does not bring it back', async () => {
    const { view } = renderAt(link('weather_product', 'harbor-point'))
    await settled('weather_product')
    await waitFor(() => expect(box('harbor-point').checked).toBe(true))
    fireEvent.click(box('harbor-point'))
    await refetch(view.queryClient)
    expect(box('harbor-point').checked).toBe(false)
  })

  it('can be changed on a forecast, and a refetch keeps the choice', async () => {
    const { view } = renderAt(link('forecast', 'harbor-point'))
    await settled('forecast')
    await waitFor(() => expect(forecastZone().value).toBe('harbor-point'))
    fireEvent.change(forecastZone(), { target: { value: 'north-county' } })
    await refetch(view.queryClient)
    expect(forecastZone().value).toBe('north-county')
  })

  it('takes its generated headline along to another zone, but never an edited one', async () => {
    renderAt(link('forecast', 'harbor-point'))
    await settled('forecast')
    await waitFor(() => expect(forecastHeadline()).toBe('Forecast for Harbor Point'))
    fireEvent.change(forecastZone(), { target: { value: 'north-county' } })
    expect(forecastHeadline()).toBe('Forecast for North County')
    // Cleared: the line stays, and still follows the next pick.
    fireEvent.change(forecastZone(), { target: { value: '' } })
    expect(forecastHeadline()).toBe('Forecast for North County')
    fireEvent.change(forecastZone(), { target: { value: 'harbor-point' } })
    expect(forecastHeadline()).toBe('Forecast for Harbor Point')
    fireEvent.change(forecastZone(), { target: { value: 'north-county' } })
    fireEvent.change(screen.getByTestId('forecast-headline'), {
      target: { value: 'Forecast for North County tonight' },
    })
    fireEvent.change(forecastZone(), { target: { value: 'harbor-point' } })
    expect(forecastHeadline()).toBe('Forecast for North County tonight')
  })

  it('is applied again only by a fresh request for another zone', async () => {
    const { router } = renderAt(link('forecast', 'harbor-point'))
    await settled('forecast')
    await waitFor(() => expect(forecastZone().value).toBe('harbor-point'))
    await router.navigate(link('forecast', 'north-county'))
    await waitFor(() => expect(forecastZone().value).toBe('north-county'))
  })
})

describe('useStartingZone', () => {
  it('waits while the editor is frozen, then settles', () => {
    const settle = vi.fn()
    const list: UseStaffZonesResult = {
      status: 'ready',
      zones: MINE,
      isFetching: false,
      isFetchedAfterMount: true,
      error: null,
      refetch: vi.fn(),
    }
    const { rerender } = renderHook(
      ({ readOnly }) => useStartingZone({ zone: 'harbor-point', settle }, list, readOnly, vi.fn()),
      { initialProps: { readOnly: true } },
    )
    expect(settle).not.toHaveBeenCalled()
    rerender({ readOnly: false })
    expect(settle).toHaveBeenCalledOnce()
  })
})

async function refetch(client: QueryClient) {
  const calls = zones.mock.calls.length
  await client.invalidateQueries()
  expect(zones.mock.calls.length).toBeGreaterThan(calls)
}

describe.each(KINDS)('a zone a new %s must not start on', kind => {
  const nothingChosen = () => {
    if (kind === 'forecast') {
      expect(forecastZone().value).toBe('')
      expect(forecastHeadline()).toBe('')
    } else {
      for (const entry of MINE) expect(box(entry.slug).checked).toBe(false)
      // Nor a stray "no longer listed" box for a slug outside the list.
      expect(document.querySelectorAll('input[data-testid^="zone-"]:checked')).toHaveLength(0)
    }
  }
  /** Everything on screen for this link reads exactly as it does with no zone at all. */
  const textWith = async (slug?: string, client?: QueryClient) => {
    const { view } = renderAt(link(kind, slug), client)
    await settled(kind)
    await pastAutosave()
    nothingChosen()
    const text = document.body.textContent
    view.unmount()
    return text
  }

  it.each([
    ['unknown or deleted', 'gone-zone'],
    ['malformed', '%3Cscript%3E'],
  ])('%s: starts on nothing, silently', async (_name, slug) => {
    const before = count()
    const plain = await textWith()
    expect(await textWith(slug)).toBe(plain)
    expect(count()).toBe(before)
    const sent = JSON.stringify([requested, zones.mock.calls.map(call => call[1])])
    expect(sent).not.toContain(decodeURIComponent(slug))
  }, 15000)

  it('not in this exercise\'s fresh list, though another\'s cache has it: nothing is chosen', async () => {
    const plain = await textWith()
    const client = makeQueryClient()
    const theirs = [...weatherReadKey('another-exercise'), 'staff-zones']
    client.setQueryData(theirs, [zone('other-exercise-zone', 'Elsewhere')])
    expect(await textWith('other-exercise-zone', client)).toBe(plain)
    expect(client.getQueryData(theirs)).toHaveLength(1)
    const sent = JSON.stringify([requested, zones.mock.calls.map(call => call[1])])
    expect(sent).not.toContain('other-exercise-zone')
    expect(sent).not.toContain('another-exercise')
  }, 15000)

  it.each([
    ['gone from', () => zones.mockResolvedValue(MINE)],
    ['unconfirmed by', () => zones.mockRejectedValue(new Error('down'))],
  ])('a cached zone %s the fresh read is not chosen', async (_name, serveFresh) => {
    serveFresh()
    // The app's client: a copy this new would not be re-read on its own.
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
    })
    // Cached under this session's own key, as the timeline panel leaves it before the click.
    const mine = [...weatherReadKey(SESSION_EXERCISE), 'staff-zones']
    client.setQueryData(mine, [...MINE, zone('gone-zone', 'Gone Zone')])
    renderAt(link(kind, 'gone-zone'), client)
    await settled(kind)
    await pastAutosave()
    expect(zones).toHaveBeenCalled()
    nothingChosen()
  }, 15000)

  it('a list that fails: no choice, no word of it, and a retry does not apply it', async () => {
    zones.mockRejectedValue(new Error('down'))
    renderAt(link(kind, 'harbor-point'))
    const retry = await screen.findByRole('button', { name: 'Retry' }, { timeout: 4000 })
    expect(document.body.textContent).not.toContain('harbor-point')
    zones.mockResolvedValue(MINE)
    fireEvent.click(retry)
    await settled(kind)
    nothingChosen()
  }, 15000)
})
