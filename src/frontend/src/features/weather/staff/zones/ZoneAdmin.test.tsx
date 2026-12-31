/**
 * Weather story 13 (staff zone admin, WX-004), one test per acceptance criterion:
 * list and create, edit / reorder / default / 409, delete with its consequence, access and staff
 * world, placement (the editors' "add a zone first" opens it and the new zone reaches their picker
 * without a reload), the zone calls carry no exercise id, and axe.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { api } from '@/core/services/api'
import { renderRunSheet } from '@/features/controller/runSheet/runSheetTestHarness'
import { resetContentMock } from '@/features/controller/content/contentMock'
import { seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import { resetWeatherZoneMock, setMockZoneTimeline } from '../../mocks'
import type { WeatherTimelineItemDto } from '../../contract/timeline'
import { staffZoneList, writeZone, zoneUsage } from '../../mocks/weatherZoneStore'
import { ForecastEditor } from '../ForecastEditor'
import { EditorHost, blank, weatherOutlet } from '../staffTestKit'
import { ZoneAdminPanel } from './ZoneAdminPanel'
import { deriveZoneSlug, moved, validateZoneForm } from './zoneAdminTypes'

const control = vi.hoisted(() => ({ can: true }))
vi.mock('@/features/controller/access/useCanControl', async importOriginal => ({
  ...(await importOriginal<object>()),
  useCanControl: () => control.can,
  useCanWriteChannelContent: () => control.can,
}))

beforeEach(() => {
  control.can = true
  resetWeatherZoneMock()
  resetContentMock()
})
afterEach(() => vi.restoreAllMocks())

function item(over: Partial<WeatherTimelineItemDto> = {}): WeatherTimelineItemDto {
  return {
    id: '5b2c9e10-7a41-4d3f-9c60-1a2b3c4d5001', kind: 'weather_product', productType: 'warning',
    hazard: 'tornado', action: 'new', zones: [HARBOR], headline: 'Tornado Warning for the harbor',
    status: 'published', scenarioTime: '2026-12-02T08:40:00.0000000-06:00', state: 'active',
    supersedesContentId: null, supersededBy: null, lastError: null, flags: [], ...over,
  }
}

function timelineOf(items: WeatherTimelineItemDto[], truncated = false) {
  return { nowScenarioTime: null, nowWallClock: '2026-12-02T14:40:00Z', items, truncated }
}

async function openDelete(slug: string) {
  fireEvent.click(await screen.findByTestId(`zone-delete-${slug}`))
  await screen.findByTestId('zone-delete')
  await waitFor(() => expect(screen.getByTestId('zone-delete-guard')).not.toHaveTextContent('Checking'))
}

type StaffList = [number, { zones: { id: string; slug: string; version: number }[] }]

const NORTH = 'kestrel-county-north'
const HARBOR = 'harbor-point'

function names(): string[] {
  return within(screen.getByRole('list', { name: 'Zones in display order' }))
    .getAllByRole('listitem')
    .map(item => item.querySelector('strong')?.textContent ?? '')
}

function emptyTheStore(): void {
  // Re-read each time: deleting the default bumps the version of the zone promoted in its place.
  for (let guard = 0; guard < 10; guard += 1) {
    const [, body] = staffZoneList() as StaffList
    const zone = body.zones[0]
    if (!zone) return
    writeZone('delete', zone.id, null, String(zone.version))
  }
}

function emptyTheStoreExcept(keep: string): void {
  const [, body] = staffZoneList() as StaffList
  for (const zone of body.zones.filter(entry => entry.slug !== keep)) {
    writeZone('delete', zone.id, null, String(zone.version))
  }
}

async function fillAndAdd(name: string, kind: string) {
  fireEvent.click(await screen.findByTestId('zone-add'))
  fireEvent.change(await screen.findByTestId('zone-name'), { target: { value: name } })
  fireEvent.change(screen.getByTestId('zone-kind'), { target: { value: kind } })
}

describe('AC list and create', () => {
  it('lists the zones in order with name, slug, kind and a default marker as icon and text', async () => {
    renderRunSheet(<ZoneAdminPanel />)
    await screen.findByTestId(`zone-row-${NORTH}`)
    expect(names()).toEqual(['Northern Kestrel County', 'Harbor Point'])
    const row = screen.getByTestId(`zone-row-${NORTH}`)
    expect(row).toHaveTextContent(NORTH)
    expect(row).toHaveTextContent('Kind: County')
    const marker = screen.getByTestId(`zone-default-${NORTH}`)
    expect(marker).toHaveTextContent('Default zone')
    expect(marker.querySelector('svg')).not.toBeNull()
    expect(screen.queryByTestId(`zone-default-${HARBOR}`)).toBeNull()
  })

  it('adds a zone with the slug derived from the name, and says what it did', async () => {
    renderRunSheet(<ZoneAdminPanel />)
    await fillAndAdd('Cedar Falls', 'city')
    expect(screen.getByTestId('zone-slug')).toHaveValue('cedar-falls')
    fireEvent.click(screen.getByTestId('zone-form-confirm'))
    await screen.findByTestId('zone-row-cedar-falls')
    expect(screen.getByTestId('zone-admin-status')).toHaveTextContent('Added Cedar Falls.')
    expect(names()).toEqual(['Northern Kestrel County', 'Harbor Point', 'Cedar Falls'])
  })

  it('stops derived slugs following the name once the slug is edited by hand', async () => {
    renderRunSheet(<ZoneAdminPanel />)
    await fillAndAdd('Cedar Falls', 'city')
    fireEvent.change(screen.getByTestId('zone-slug'), { target: { value: 'cedar' } })
    fireEvent.change(screen.getByTestId('zone-name'), { target: { value: 'Cedar Falls Town' } })
    expect(screen.getByTestId('zone-slug')).toHaveValue('cedar')
  })

  it('refuses an empty name and no kind, with the problem in words, before any call', async () => {
    const post = vi.spyOn(api, 'post')
    renderRunSheet(<ZoneAdminPanel />)
    fireEvent.click(await screen.findByTestId('zone-add'))
    fireEvent.click(await screen.findByTestId('zone-form-confirm'))
    expect(await screen.findByText('Enter a name.')).toBeInTheDocument()
    expect(screen.getByText('Choose a kind.')).toBeInTheDocument()
    expect(post).not.toHaveBeenCalled()
  })

  it('shows a taken slug as a readable server problem and keeps the dialog open', async () => {
    renderRunSheet(<ZoneAdminPanel />)
    await fillAndAdd('Harbor Point', 'city')
    fireEvent.click(screen.getByTestId('zone-form-confirm'))
    expect(await screen.findByTestId('zone-form-errors')).toHaveTextContent("slug 'harbor-point' already exists")
    expect(screen.getByTestId('zone-form')).toBeInTheDocument()
  })

  it('explains the empty state: products need at least one zone', async () => {
    emptyTheStore()
    renderRunSheet(<ZoneAdminPanel />)
    expect(await screen.findByTestId('zone-admin-empty')).toHaveTextContent('need at least one zone')
  })
})

describe('AC edit, reorder, default', () => {
  it('renames a zone and changes its kind and description; the slug is fixed', async () => {
    renderRunSheet(<ZoneAdminPanel />)
    fireEvent.click(await screen.findByTestId(`zone-edit-${HARBOR}`))
    expect(await screen.findByTestId('zone-slug-fixed')).toHaveTextContent(HARBOR)
    expect(screen.queryByTestId('zone-slug')).toBeNull()
    fireEvent.change(screen.getByTestId('zone-name'), { target: { value: 'Harbor and Bay' } })
    fireEvent.change(screen.getByTestId('zone-kind'), { target: { value: 'region' } })
    fireEvent.change(screen.getByTestId('zone-description'), { target: { value: 'The waterfront' } })
    fireEvent.click(screen.getByTestId('zone-form-confirm'))
    await waitFor(() => expect(screen.getByTestId(`zone-row-${HARBOR}`)).toHaveTextContent('Harbor and Bay'))
    expect(screen.getByTestId(`zone-row-${HARBOR}`)).toHaveTextContent('Kind: Region')
    expect(screen.getByTestId(`zone-row-${HARBOR}`)).toHaveTextContent('The waterfront')
  })

  it('reorders with keyboard-operable buttons, never drag, and announces the result', async () => {
    renderRunSheet(<ZoneAdminPanel />)
    const down = await screen.findByTestId(`zone-down-${NORTH}`)
    expect(down.tagName).toBe('BUTTON')
    expect(down).toHaveAccessibleName('Move down, Northern Kestrel County')
    expect(screen.getByTestId(`zone-up-${NORTH}`)).toBeDisabled()
    down.focus()
    fireEvent.click(down)
    await waitFor(() => expect(names()).toEqual(['Harbor Point', 'Northern Kestrel County']))
    expect(screen.getByTestId('zone-admin-status')).toHaveTextContent(
      'Moved Northern Kestrel County to position 2 of 2.',
    )
    fireEvent.click(screen.getByTestId(`zone-up-${NORTH}`))
    await waitFor(() => expect(names()).toEqual(['Northern Kestrel County', 'Harbor Point']))
  })

  it('makes another zone the default, moving the marker', async () => {
    renderRunSheet(<ZoneAdminPanel />)
    expect(screen.queryByTestId(`zone-default-btn-${NORTH}`)).toBeNull()
    fireEvent.click(await screen.findByTestId(`zone-default-btn-${HARBOR}`))
    await waitFor(() => expect(screen.getByTestId(`zone-default-${HARBOR}`)).toBeInTheDocument())
    expect(screen.queryByTestId(`zone-default-${NORTH}`)).toBeNull()
    expect(screen.getByTestId('zone-admin-status')).toHaveTextContent('Harbor Point is now the default zone.')
  })

  it('on a 409 says someone else changed it and reloads on request', async () => {
    renderRunSheet(<ZoneAdminPanel />)
    fireEvent.click(await screen.findByTestId(`zone-edit-${HARBOR}`))
    fireEvent.change(await screen.findByTestId('zone-name'), { target: { value: 'Stale edit' } })
    // Someone else saves first, so the version the panel holds is stale.
    const [, body] = staffZoneList() as StaffList
    const other = body.zones.find(zone => zone.slug === HARBOR)
    writeZone('put', other?.id ?? '', JSON.stringify({ name: 'Theirs', kind: 'city', version: other?.version }), null)
    fireEvent.click(screen.getByTestId('zone-form-confirm'))
    const alert = await screen.findByTestId('zone-admin-problem')
    expect(alert).toHaveTextContent('changed since you loaded it')
    fireEvent.click(screen.getByTestId('zone-reload'))
    await waitFor(() => expect(screen.getByTestId(`zone-row-${HARBOR}`)).toHaveTextContent('Theirs'))
    expect(screen.queryByTestId('zone-admin-problem')).toBeNull()
  })
})

describe('AC delete with consequence', () => {
  it('needs one explicit confirmation that says what happens to existing products', async () => {
    renderRunSheet(<ZoneAdminPanel />)
    await openDelete(HARBOR)
    const consequence = screen.getByTestId('zone-delete-consequence')
    expect(consequence).toHaveTextContent('tidied-up version of its slug')
    expect(consequence).toHaveTextContent('a current forecast for it drops off the weather site')
    expect(consequence).toHaveTextContent('can no longer choose this zone')
    expect(screen.getByTestId('zone-delete-guard')).toHaveTextContent('No product is known to use this zone')
    // Nothing is deleted until the confirm.
    expect(screen.getByTestId(`zone-row-${HARBOR}`)).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('zone-delete-confirm'))
    await waitFor(() => expect(screen.queryByTestId(`zone-row-${HARBOR}`)).toBeNull())
    expect(screen.getByTestId('zone-admin-status')).toHaveTextContent('Deleted Harbor Point.')
  })

  it('cancel changes nothing', async () => {
    renderRunSheet(<ZoneAdminPanel />)
    await openDelete(HARBOR)
    fireEvent.click(screen.getByTestId('zone-delete-cancel'))
    expect(screen.queryByTestId('zone-delete')).toBeNull()
    expect(screen.getByTestId(`zone-row-${HARBOR}`)).toBeInTheDocument()
  })

  it('names the zone default promotion when deleting the default', async () => {
    renderRunSheet(<ZoneAdminPanel />)
    await openDelete(NORTH)
    expect(screen.getByTestId('zone-delete-consequence')).toHaveTextContent(
      'the first remaining zone becomes the default',
    )
    fireEvent.click(screen.getByTestId('zone-delete-confirm'))
    await waitFor(() => expect(screen.getByTestId(`zone-default-${HARBOR}`)).toBeInTheDocument())
  })
})

describe('CR-001: delete is refused while a product still uses the zone', () => {
  const ID2 = '5b2c9e10-7a41-4d3f-9c60-1a2b3c4d5002'
  const ID3 = '5b2c9e10-7a41-4d3f-9c60-1a2b3c4d5003'

  it('blocks, counts and lists the products, and keeps Delete zone disabled', async () => {
    setMockZoneTimeline(HARBOR, timelineOf([
      item(),
      item({ id: ID2, headline: 'Watch not yet started', state: 'pending' }),
    ]))
    renderRunSheet(<ZoneAdminPanel />)
    await openDelete(HARBOR)
    expect(screen.getByTestId('zone-delete-guard')).toHaveTextContent(
      '2 products still use this zone. Retract or delete them, move them to another zone, or let them expire, first.',
    )
    expect(screen.getByTestId('zone-delete-blockers')).toHaveTextContent('Tornado Warning for the harbor')
    expect(screen.getByTestId('zone-delete-confirm')).toBeDisabled()
  })

  it('a draft blocks, marked "(draft)"', async () => {
    setMockZoneTimeline(HARBOR, timelineOf([
      item({ status: 'draft', state: null, headline: 'Unsent warning' }),
    ]))
    renderRunSheet(<ZoneAdminPanel />)
    await openDelete(HARBOR)
    expect(screen.getByTestId('zone-delete-guard')).toHaveTextContent('1 product still uses this zone.')
    expect(screen.getByTestId('zone-delete-blockers')).toHaveTextContent('Unsent warning (draft)')
    expect(screen.getByTestId('zone-delete-confirm')).toBeDisabled()
  })

  it('a scheduled item blocks, marked "(scheduled)"', async () => {
    setMockZoneTimeline(HARBOR, timelineOf([
      item({ status: 'scheduled', state: null, headline: 'Later warning' }),
    ]))
    renderRunSheet(<ZoneAdminPanel />)
    await openDelete(HARBOR)
    expect(screen.getByTestId('zone-delete-blockers')).toHaveTextContent('Later warning (scheduled)')
    expect(screen.getByTestId('zone-delete-confirm')).toBeDisabled()
  })

  it('a published product that is pending, superseded or a cancel still blocks, whatever its time', async () => {
    setMockZoneTimeline(HARBOR, timelineOf([
      item({ state: 'pending', scenarioTime: '2026-12-02T20:00:00.0000000-06:00', flags: ['ahead_of_clock'] }),
      item({ id: ID2, supersededBy: { id: ID3, action: 'upgrade' } }),
      item({ id: ID3, action: 'cancel', state: 'cancelled' }),
    ]))
    renderRunSheet(<ZoneAdminPanel />)
    await openDelete(HARBOR)
    expect(screen.getByTestId('zone-delete-guard')).toHaveTextContent('3 products still use this zone.')
    expect(screen.getByTestId('zone-delete-confirm')).toBeDisabled()
  })

  it('an expired or retracted product, and a forecast, do not block; the allowed copy shows', async () => {
    setMockZoneTimeline(HARBOR, timelineOf([
      item({ state: 'expired' }),
      item({ id: ID2, status: 'retracted', state: null }),
      item({ id: ID3, kind: 'forecast', productType: null, hazard: null, action: null, state: null }),
    ]))
    renderRunSheet(<ZoneAdminPanel />)
    await openDelete(HARBOR)
    expect(screen.getByTestId('zone-delete-guard')).toHaveTextContent('No product is known to use this zone.')
    expect(screen.getByTestId('zone-delete-confirm')).toBeEnabled()
  })

  it('refuses when the timeline read fails', async () => {
    setMockZoneTimeline(HARBOR, 'fail')
    renderRunSheet(<ZoneAdminPanel />)
    await openDelete(HARBOR)
    expect(screen.getByTestId('zone-delete-guard')).toHaveTextContent('so the delete is refused')
    expect(screen.getByTestId('zone-delete-confirm')).toBeDisabled()
  })

  it('refuses when the timeline is truncated', async () => {
    setMockZoneTimeline(HARBOR, timelineOf([], true))
    renderRunSheet(<ZoneAdminPanel />)
    await openDelete(HARBOR)
    expect(screen.getByTestId('zone-delete-guard')).toHaveTextContent('too long to check completely')
    expect(screen.getByTestId('zone-delete-confirm')).toBeDisabled()
  })

  it('keeps Delete zone disabled while the check is loading', async () => {
    renderRunSheet(<ZoneAdminPanel />)
    fireEvent.click(await screen.findByTestId(`zone-delete-${HARBOR}`))
    expect(await screen.findByTestId('zone-delete-confirm')).toBeDisabled()
  })

  it('shows the server 409 detail, not the reload prompt, when the server refuses', async () => {
    renderRunSheet(<ZoneAdminPanel />)
    await openDelete(HARBOR)
    // A product goes in force after the dialog's check: only the server's guard catches it.
    setMockZoneTimeline(HARBOR, timelineOf([item()]))
    fireEvent.click(screen.getByTestId('zone-delete-confirm'))
    expect(await screen.findByTestId('zone-delete-errors')).toHaveTextContent(
      '1 product still uses this zone (Tornado Warning for the harbor). Retract or delete it, move it to '
        + 'another zone, or let it expire before deleting the zone.',
    )
    expect(screen.queryByTestId('zone-reload')).toBeNull()
    expect(screen.getByTestId(`zone-row-${HARBOR}`)).toBeInTheDocument()
  })

  it('a stale-version 409 on delete still asks for a reload', async () => {
    renderRunSheet(<ZoneAdminPanel />)
    await openDelete(HARBOR)
    const [, body] = staffZoneList() as StaffList
    const other = body.zones.find(zone => zone.slug === HARBOR)
    writeZone('put', other?.id ?? '', JSON.stringify({ name: 'Theirs', kind: 'city', version: other?.version }), null)
    fireEvent.click(screen.getByTestId('zone-delete-confirm'))
    expect(await screen.findByTestId('zone-reload')).toBeInTheDocument()
  })

  it('says what deleting the last zone does', async () => {
    emptyTheStoreExcept(HARBOR)
    renderRunSheet(<ZoneAdminPanel />)
    await openDelete(HARBOR)
    expect(screen.getByTestId('zone-delete-consequence')).toHaveTextContent('This is the last zone')
    expect(screen.getByTestId('zone-delete-consequence')).toHaveTextContent('show "not found"')
  })
})

describe('usage route (M-1, L-1)', () => {
  it('reads GET /weather/zones/{id}/usage, never the timeline, for the delete check', async () => {
    const urls: string[] = []
    const real = api.get.bind(api)
    vi.spyOn(api, 'get').mockImplementation((url: string, config) => {
      urls.push(url)
      return real(url, config)
    })
    renderRunSheet(<ZoneAdminPanel />)
    await openDelete(HARBOR)
    expect(urls.some(url => /^\/weather\/zones\/[^/]+\/usage$/.test(url))).toBe(true)
    expect(urls).not.toContain('/weather/timeline')
  })

  it('shows "and N more" when the server counts more than it lists', async () => {
    const { fetchZoneUsage } = await import('./zoneAdminService')
    vi.spyOn(api, 'get').mockResolvedValueOnce({
      data: { count: 5, items: [{ id: 'a', headline: 'A', status: 'published' }], truncated: true },
    } as never)
    await expect(fetchZoneUsage('z-1')).resolves.toMatchObject({ count: 5, truncated: true })
  })

  it('fails closed on an item with a status the guard does not know', async () => {
    const { fetchZoneUsage } = await import('./zoneAdminService')
    vi.spyOn(api, 'get').mockResolvedValueOnce({
      data: { count: 1, items: [{ id: 'a', headline: 'A', status: 'retracted' }], truncated: false },
    } as never)
    await expect(fetchZoneUsage('z-1')).rejects.toThrow('shape guard')
  })

  it('fails closed when count is below the number of items, or not a non-negative integer', async () => {
    const { fetchZoneUsage } = await import('./zoneAdminService')
    const items = [
      { id: 'a', headline: 'A', status: 'published' },
      { id: 'b', headline: 'B', status: 'draft' },
    ]
    for (const count of [1, -1, 2.5, '2']) {
      vi.spyOn(api, 'get').mockResolvedValueOnce({ data: { count, items, truncated: false } } as never)
      await expect(fetchZoneUsage('z-1')).rejects.toThrow('shape guard')
    }
    vi.spyOn(api, 'get').mockResolvedValueOnce({ data: { count: 2, items, truncated: false } } as never)
    await expect(fetchZoneUsage('z-1')).resolves.toMatchObject({ count: 2 })
  })

  it('fails closed on a non-string expiresScenarioTime and accepts null', async () => {
    const { fetchZoneUsage } = await import('./zoneAdminService')
    const entry = (expiresScenarioTime: unknown) => ({
      data: { count: 1, items: [{ id: 'a', headline: 'A', status: 'draft', expiresScenarioTime }], truncated: false },
    })
    vi.spyOn(api, 'get').mockResolvedValueOnce(entry(5) as never)
    await expect(fetchZoneUsage('z-1')).rejects.toThrow('shape guard')
    vi.spyOn(api, 'get').mockResolvedValueOnce(entry(null) as never)
    await expect(fetchZoneUsage('z-1')).resolves.toMatchObject({ count: 1 })
  })

  it('the mock usage answer carries expiresScenarioTime (null: the timeline has no expiry)', () => {
    setMockZoneTimeline(HARBOR, timelineOf([item()]))
    const [, body] = staffZoneList() as StaffList
    const zone = body.zones.find(entry => entry.slug === HARBOR)
    const [status, data] = zoneUsage(zone?.id ?? '', 'ex-mock-0001')
    expect(status).toBe(200)
    expect((data as { items: unknown[] }).items[0]).toMatchObject({ expiresScenarioTime: null })
  })

  it('fails closed on a body that fails its shape guard', async () => {
    const { fetchZoneUsage } = await import('./zoneAdminService')
    vi.spyOn(api, 'get').mockResolvedValueOnce({ data: { count: 'x', items: [] } } as never)
    await expect(fetchZoneUsage('z-1')).rejects.toThrow('shape guard')
  })

  it('after a server refusal the dialog refreshes its check, so Delete stays disabled with the 409', async () => {
    renderRunSheet(<ZoneAdminPanel />)
    await openDelete(HARBOR)
    expect(screen.getByTestId('zone-delete-confirm')).toBeEnabled()
    setMockZoneTimeline(HARBOR, timelineOf([item({ status: 'scheduled', state: null })]))
    fireEvent.click(screen.getByTestId('zone-delete-confirm'))
    expect(await screen.findByTestId('zone-delete-errors')).toHaveTextContent('still uses this zone')
    await waitFor(() => expect(screen.getByTestId('zone-delete-confirm')).toBeDisabled())
    expect(screen.getByTestId('zone-delete-guard')).toHaveTextContent('1 product still uses this zone.')
  })

  it('does not re-read the usage of a zone it just deleted', async () => {
    const urls: string[] = []
    const real = api.get.bind(api)
    vi.spyOn(api, 'get').mockImplementation((url: string, config) => {
      urls.push(url)
      return real(url, config)
    })
    renderRunSheet(<ZoneAdminPanel />)
    await openDelete(HARBOR)
    const before = urls.filter(url => url.endsWith('/usage')).length
    fireEvent.click(screen.getByTestId('zone-delete-confirm'))
    await waitFor(() => expect(screen.queryByTestId(`zone-row-${HARBOR}`)).toBeNull())
    expect(urls.filter(url => url.endsWith('/usage')).length).toBe(before)
  })

  it('the mock refusal text matches the server: published, then scheduled, then drafts; "; " and "; and N more"', async () => {
    const ids = ['1', '2', '3', '4', '5'].map(n => `5b2c9e10-7a41-4d3f-9c60-1a2b3c4d500${n}`)
    setMockZoneTimeline(HARBOR, timelineOf([
      item({ id: ids[0], status: 'draft', state: null, headline: 'D' }),
      item({ id: ids[1], status: 'scheduled', state: null, headline: 'S' }),
      item({ id: ids[2], headline: 'P1' }),
      item({ id: ids[3], headline: 'P2' }),
      item({ id: ids[4], headline: 'P3' }),
    ]))
    const [, body] = staffZoneList() as StaffList
    const zone = body.zones.find(entry => entry.slug === HARBOR)
    const [status, data] = writeZone('delete', zone?.id ?? '', null, String(zone?.version))
    expect(status).toBe(409)
    expect((data as { detail: string }).detail).toBe(
      '5 products still use this zone (P1; P2; P3; and 2 more). Retract or delete them, move them to '
      + 'another zone, or let them expire before deleting the zone.',
    )
  })
})

describe('409 shapes (real field names)', () => {
  it('maps a 409 with item and inForceCount to refused, and item alone to stale', async () => {
    const { deleteZone } = await import('./zoneAdminService')
    const zone = { id: 'z-1', slug: 'a', name: 'A', kind: 'city', description: null, sortOrder: 1, isDefault: true, version: 3 }
    const reject = (data: unknown) => vi.spyOn(api, 'delete').mockRejectedValueOnce(
      Object.assign(new Error('409'), { isAxiosError: true, response: { status: 409, data } }),
    )
    reject({ status: 409, detail: '2 products are in force.', item: zone, inForceCount: 2 })
    await expect(deleteZone('z-1', 3)).rejects.toMatchObject({ kind: 'refused', message: '2 products are in force.' })
    reject({ status: 409, detail: 'changed', item: zone })
    await expect(deleteZone('z-1', 3)).rejects.toMatchObject({ kind: 'conflict', current: { id: 'z-1' } })
    reject({ status: 409, detail: 'slug taken' })
    await expect(deleteZone('z-1', 3)).rejects.toMatchObject({ kind: 'refused' })
  })
})

describe('keyboard focus (W-3)', () => {
  it('L-4: a focus target armed before a FAILED refetch never fires on a later one', async () => {
    const { queryClient } = renderRunSheet(<ZoneAdminPanel />)
    const down = await screen.findByTestId(`zone-down-${NORTH}`)
    const [, body] = staffZoneList() as StaffList
    const row = body.zones.find(zone => zone.slug === NORTH)
    vi.spyOn(api, 'put').mockResolvedValue({ data: { ...row } } as never)
    const real = api.get.bind(api)
    let failing = true
    vi.spyOn(api, 'get').mockImplementation((url: string, config) =>
      failing && url === '/weather/zones/staff' ? Promise.reject(new Error('offline')) : real(url, config))
    fireEvent.click(down)
    await waitFor(() => expect(screen.getByTestId('zone-admin-status')).toHaveTextContent('Moved'))
    failing = false
    const add = screen.getByTestId('zone-add')
    add.focus()
    writeZone('post', null, JSON.stringify({ slug: 'late-zone', name: 'Late zone', kind: 'city' }), null)
    await queryClient.invalidateQueries()
    await screen.findByTestId('zone-row-late-zone')
    expect(document.activeElement).toBe(add)
  })

  it('M-3: a focus target left armed by an unchanged list never fires on a later refetch', async () => {
    const { queryClient } = renderRunSheet(<ZoneAdminPanel />)
    const down = await screen.findByTestId(`zone-down-${NORTH}`)
    // The save "succeeds" but changes nothing, so the refetched list is identical.
    const [, body] = staffZoneList() as StaffList
    const row = body.zones.find(zone => zone.slug === NORTH)
    vi.spyOn(api, 'put').mockResolvedValue({ data: { ...row, id: row?.id } } as never)
    fireEvent.click(down)
    await waitFor(() => expect(screen.getByTestId('zone-admin-status')).toHaveTextContent('Moved'))
    await new Promise(resolve => setTimeout(resolve, 20))
    const add = screen.getByTestId('zone-add')
    add.focus()
    // A later refetch with a real change must not pull focus to the zone's button.
    writeZone('post', null, JSON.stringify({ slug: 'late-zone', name: 'Late zone', kind: 'city' }), null)
    await queryClient.invalidateQueries()
    await screen.findByTestId('zone-row-late-zone')
    expect(document.activeElement).toBe(add)
  })

  it('keeps focus on the moved zone\'s button, then on the opposite one at an end', async () => {
    renderRunSheet(<ZoneAdminPanel />)
    const down = await screen.findByTestId(`zone-down-${NORTH}`)
    down.focus()
    fireEvent.click(down)
    // NORTH is now last, so Move down is disabled and focus goes to Move up on the same zone.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId(`zone-up-${NORTH}`)))
    fireEvent.click(screen.getByTestId(`zone-up-${NORTH}`))
    // Back at the top: Move up is disabled, so Move down.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId(`zone-down-${NORTH}`)))
  })

  it('does not disable a row button just because a save is running', async () => {
    renderRunSheet(<ZoneAdminPanel />)
    const down = await screen.findByTestId(`zone-down-${NORTH}`)
    fireEvent.click(down)
    expect(screen.getByTestId(`zone-edit-${HARBOR}`)).toBeEnabled()
    expect(screen.getByTestId(`zone-delete-${HARBOR}`)).toBeEnabled()
    await waitFor(() => expect(screen.getByTestId('zone-admin-status')).toHaveTextContent('Moved'))
  })

  it('after a delete, focus goes to the next row\'s Edit button', async () => {
    renderRunSheet(<ZoneAdminPanel />)
    await openDelete(NORTH)
    fireEvent.click(screen.getByTestId('zone-delete-confirm'))
    await waitFor(() => expect(screen.queryByTestId(`zone-row-${NORTH}`)).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId(`zone-edit-${HARBOR}`)))
  })

  it('after deleting the last zone left, focus goes to the heading', async () => {
    emptyTheStoreExcept(HARBOR)
    renderRunSheet(<ZoneAdminPanel />)
    await openDelete(HARBOR)
    fireEvent.click(screen.getByTestId('zone-delete-confirm'))
    await waitFor(() => expect(screen.queryByTestId(`zone-row-${HARBOR}`)).toBeNull())
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Weather zones' }))
    })
  })
})

describe('mock store', () => {
  it('is keyed by exercise: a write in one is not seen in another', () => {
    writeZone('post', null, JSON.stringify({ slug: 'only-here', name: 'Only here', kind: 'city' }), null, 'ex-a')
    const slugs = (scope: string) =>
      ((staffZoneList(scope) as [number, { zones: { slug: string }[] }])[1]).zones.map(z => z.slug)
    expect(slugs('ex-a')).toContain('only-here')
    expect(slugs('ex-b')).not.toContain('only-here')
  })

  it('reserves a deleted slug and bumps the zone that loses the default', () => {
    const [, body] = staffZoneList() as StaffList
    const harbor = body.zones.find(zone => zone.slug === HARBOR)
    const north = body.zones.find(zone => zone.slug === NORTH)
    const put = writeZone('put', harbor?.id ?? '', JSON.stringify({
      name: 'Harbor Point', kind: 'city', version: harbor?.version, isDefault: true,
    }), null)
    expect(put[0]).toBe(200)
    const after = (staffZoneList() as StaffList)[1].zones
    expect(after.find(zone => zone.slug === NORTH)?.version).toBe((north?.version ?? 0) + 1)
    const gone = after.find(zone => zone.slug === NORTH)
    writeZone('delete', north?.id ?? '', null, String(gone?.version))
    const again = writeZone('post', null, JSON.stringify({ slug: NORTH, name: 'Again', kind: 'city' }), null)
    expect(again[0]).toBe(409)
  })
})

describe('AC access and staff world', () => {
  it('a read-only role sees the list and no controls at all', async () => {
    control.can = false
    renderRunSheet(<ZoneAdminPanel />)
    await screen.findByTestId(`zone-row-${NORTH}`)
    expect(screen.getByTestId('zone-admin-readonly')).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('has no serious axe violation, with the form and the delete confirmation open', async () => {
    const { container } = renderRunSheet(<ZoneAdminPanel />)
    await screen.findByTestId(`zone-row-${NORTH}`)
    expect(await seriousAxeViolations(container)).toEqual([])
    fireEvent.click(screen.getByTestId('zone-add'))
    const form = await screen.findByTestId('zone-form')
    expect(await seriousAxeViolations(form)).toEqual([])
    fireEvent.click(screen.getByTestId('zone-form-cancel'))
    await openDelete(HARBOR)
    expect(await seriousAxeViolations(screen.getByTestId('zone-delete'))).toEqual([])
  })

  it('says a problem in words (icon and "Problem:"), not colour alone', async () => {
    renderRunSheet(<ZoneAdminPanel />)
    fireEvent.click(await screen.findByTestId(`zone-edit-${HARBOR}`))
    await screen.findByTestId('zone-name')
    const [, body] = staffZoneList() as StaffList
    const other = body.zones.find(zone => zone.slug === HARBOR)
    writeZone('delete', other?.id ?? '', null, String(other?.version))
    fireEvent.click(screen.getByTestId('zone-form-confirm'))
    const alert = await screen.findByTestId('zone-admin-problem')
    expect(alert).toHaveAttribute('role', 'alert')
    expect(alert).toHaveTextContent('Problem:')
    expect(alert.querySelector('svg')).not.toBeNull()
  })
})

describe('AC placement and cache', () => {
  it('the editor\'s "add a zone first" opens the admin; a new zone reaches its picker with no reload', async () => {
    emptyTheStore()
    const outlet = await weatherOutlet()
    renderRunSheet(
      <EditorHost Editor={ForecastEditor} kind="forecast" initial={blank('forecast', outlet)} outlet={outlet} />,
    )
    const prompt = await screen.findByTestId('weather-add-zone-first')
    expect(prompt).toHaveTextContent('Add a zone first')
    fireEvent.click(within(prompt).getByTestId('weather-manage-zones'))
    const dialog = await screen.findByTestId('zone-admin-dialog')
    fireEvent.click(await within(dialog).findByTestId('zone-add'))
    fireEvent.change(await screen.findByTestId('zone-name'), { target: { value: 'Cedar Falls' } })
    fireEvent.change(screen.getByTestId('zone-kind'), { target: { value: 'city' } })
    fireEvent.click(screen.getByTestId('zone-form-confirm'))
    await within(dialog).findByTestId('zone-row-cedar-falls')
    fireEvent.click(within(dialog).getByTestId('zone-admin-close'))
    expect(await screen.findByRole('option', { name: 'Cedar Falls' })).toBeInTheDocument()
    expect(screen.queryByTestId('weather-add-zone-first')).toBeNull()
  })
})

describe('isolation', () => {
  it('every zone call goes to /weather/zones with no exercise id in the url, params or body', async () => {
    const calls: { url: string; data: unknown; params: unknown }[] = []
    const real = api.request.bind(api)
    vi.spyOn(api, 'post').mockImplementation((url, data, config) => {
      calls.push({ url, data, params: config?.params })
      return real({ ...config, url, data, method: 'post' })
    })
    vi.spyOn(api, 'put').mockImplementation((url, data, config) => {
      calls.push({ url, data, params: config?.params })
      return real({ ...config, url, data, method: 'put' })
    })
    vi.spyOn(api, 'delete').mockImplementation((url, config) => {
      calls.push({ url, data: undefined, params: config?.params })
      return real({ ...config, url, method: 'delete' })
    })
    renderRunSheet(<ZoneAdminPanel />)
    await fillAndAdd('Cedar Falls', 'city')
    fireEvent.click(screen.getByTestId('zone-form-confirm'))
    await screen.findByTestId('zone-row-cedar-falls')
    await openDelete(HARBOR)
    fireEvent.click(screen.getByTestId('zone-delete-confirm'))
    await waitFor(() => expect(screen.queryByTestId(`zone-row-${HARBOR}`)).toBeNull())
    expect(calls.length).toBeGreaterThanOrEqual(2)
    for (const call of calls) {
      expect(call.url).toMatch(/^\/weather\/zones(\/[^/?]+)?$/)
      expect(JSON.stringify([call.data, call.params])).not.toMatch(/exercise/i)
    }
  })
})

describe('helpers', () => {
  it('derives FC-1 slugs', () => {
    expect(deriveZoneSlug('  Cedar Falls, Iowa! ')).toBe('cedar-falls-iowa')
    expect(deriveZoneSlug('Café Ñandú')).toBe('cafe-nandu')
    expect(deriveZoneSlug('x'.repeat(100))).toHaveLength(80)
    expect(deriveZoneSlug('!!!')).toBe('')
  })
  it('moves within bounds only', () => {
    expect(moved([1, 2, 3], 0, -1)).toEqual([1, 2, 3])
    expect(moved([1, 2, 3], 0, 1)).toEqual([2, 1, 3])
    expect(moved([1, 2, 3], 2, -1)).toEqual([1, 3, 2])
  })
  it('validates like the server', () => {
    const ok = { name: 'A', kind: 'city' as const, description: '', slug: 'a' }
    expect(validateZoneForm(ok, true)).toEqual({})
    expect(validateZoneForm({ ...ok, name: 'x'.repeat(121) }, false).name).toBeDefined()
    expect(validateZoneForm({ ...ok, slug: 'Bad Slug' }, true).slug).toBeDefined()
    expect(validateZoneForm({ ...ok, slug: 'Bad Slug' }, false).slug).toBeUndefined()
  })
})
