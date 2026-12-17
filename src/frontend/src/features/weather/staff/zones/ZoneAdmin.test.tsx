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
import { resetWeatherZoneMock } from '../../mocks'
import { staffZoneList, writeZone } from '../../mocks/weatherZoneStore'
import { ForecastEditor } from '../ForecastEditor'
import { EditorHost, blank, weatherOutlet } from '../staffTestKit'
import { ZoneAdminPanel } from './ZoneAdminPanel'
import { deriveZoneSlug, moved, validateZoneForm } from './zoneAdminTypes'

const control = vi.hoisted(() => ({ can: true }))
vi.mock('@/features/controller/access/useCanControl', () => ({
  useCanControl: () => control.can,
}))

beforeEach(() => {
  control.can = true
  resetWeatherZoneMock()
  resetContentMock()
})
afterEach(() => vi.restoreAllMocks())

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
    const [, body] = staffZoneList() as [number, { zones: { id: string; version: number }[] }]
    const zone = body.zones[0]
    if (!zone) return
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
    const [, body] = staffZoneList() as [number, { zones: { id: string; slug: string; version: number; kind: string }[] }]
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
    fireEvent.click(await screen.findByTestId(`zone-delete-${HARBOR}`))
    const consequence = await screen.findByTestId('zone-delete-consequence')
    expect(consequence).toHaveTextContent('keep the zone name')
    expect(consequence).toHaveTextContent('participants can no longer pick this zone')
    // Nothing is deleted until the confirm.
    expect(screen.getByTestId(`zone-row-${HARBOR}`)).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('zone-delete-confirm'))
    await waitFor(() => expect(screen.queryByTestId(`zone-row-${HARBOR}`)).toBeNull())
    expect(screen.getByTestId('zone-admin-status')).toHaveTextContent('Deleted Harbor Point.')
  })

  it('cancel changes nothing', async () => {
    renderRunSheet(<ZoneAdminPanel />)
    fireEvent.click(await screen.findByTestId(`zone-delete-${HARBOR}`))
    fireEvent.click(await screen.findByTestId('zone-delete-cancel'))
    expect(screen.queryByTestId('zone-delete')).toBeNull()
    expect(screen.getByTestId(`zone-row-${HARBOR}`)).toBeInTheDocument()
  })

  it('names the zone default promotion when deleting the default', async () => {
    renderRunSheet(<ZoneAdminPanel />)
    fireEvent.click(await screen.findByTestId(`zone-delete-${NORTH}`))
    expect(await screen.findByTestId('zone-delete-consequence')).toHaveTextContent('the first remaining zone becomes the default')
    fireEvent.click(screen.getByTestId('zone-delete-confirm'))
    await waitFor(() => expect(screen.getByTestId(`zone-default-${HARBOR}`)).toBeInTheDocument())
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
    fireEvent.click(screen.getByTestId(`zone-delete-${HARBOR}`))
    expect(await seriousAxeViolations(await screen.findByTestId('zone-delete'))).toEqual([])
  })

  it('says a problem in words (icon and "Problem:"), not colour alone', async () => {
    renderRunSheet(<ZoneAdminPanel />)
    fireEvent.click(await screen.findByTestId(`zone-edit-${HARBOR}`))
    await screen.findByTestId('zone-name')
    const [, body] = staffZoneList() as [number, { zones: { id: string; slug: string; version: number }[] }]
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
    fireEvent.click(screen.getByTestId(`zone-delete-${HARBOR}`))
    fireEvent.click(await screen.findByTestId('zone-delete-confirm'))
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
