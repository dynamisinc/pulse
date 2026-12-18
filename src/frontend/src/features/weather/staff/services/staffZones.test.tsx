/**
 * Weather story 11 (review MD-1/L-3): the staff zone read's guard and its cache key. The guard
 * must REJECT (throw) a body with no `zones`, a null zone, a bad or missing kind, an empty name or
 * a non-boolean `isDefault`; the key must carry the session's exercise id (XC-001 cache scope).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import { api } from '@/core/services/api'
import { useExerciseContext } from '@/core/exerciseContext'
import { makeQueryClient, renderRunSheet } from '@/features/controller/runSheet/runSheetTestHarness'
import { useStaffZones } from '../hooks/useStaffZones'
import { fetchStaffZones } from './staffZones'

const zone = (over: Record<string, unknown> = {}) => ({
  id: '1', slug: 'north', name: 'North', kind: 'county', description: null, sortOrder: 0,
  isDefault: true, version: 1, ...over,
})

/** Answers the staff zone route with `body`; every other call (scope resolution) passes through. */
function serve(body: unknown) {
  const original = api.get.bind(api)
  vi.spyOn(api, 'get').mockImplementation((url: string, config) => (
    url === '/weather/zones/staff' ? Promise.resolve({ data: body } as never) : original(url, config)
  ))
}

afterEach(() => vi.restoreAllMocks())

describe('fetchStaffZones', () => {
  it('narrows each staff zone to the four participant fields', async () => {
    serve({ zones: [zone()], canAuthor: true, authoringBlockedReason: null })
    await expect(fetchStaffZones()).resolves.toEqual([
      { slug: 'north', name: 'North', kind: 'county', isDefault: true },
    ])
  })

  it('an empty list is fine (the editors say to add a zone first)', async () => {
    serve({ zones: [], canAuthor: false, authoringBlockedReason: 'no_zones' })
    await expect(fetchStaffZones()).resolves.toEqual([])
  })

  it.each([
    ['a body with no zones', { canAuthor: true }],
    ['a body that is not an object', 'nope'],
    ['a null zone', { zones: [null] }],
    ['a zone with a bad kind', { zones: [zone({ kind: 'galaxy' })] }],
    ['a zone with no kind', { zones: [zone({ kind: undefined })] }],
    ['a zone with an empty name', { zones: [zone({ name: '' })] }],
    ['a zone with a non-boolean isDefault', { zones: [zone({ isDefault: 'yes' })] }],
  ])('rejects %s', async (_label, body) => {
    serve(body)
    await expect(fetchStaffZones()).rejects.toThrow()
  })
})

describe('useStaffZones cache key', () => {
  it('includes the session exercise id', async () => {
    serve({ zones: [zone()] })
    const client = makeQueryClient()
    function Probe() {
      const zones = useStaffZones()
      const { exerciseId } = useExerciseContext()
      return <div data-testid="probe" data-status={zones.status} data-exercise={exerciseId} />
    }
    renderRunSheet(<Probe />, client)
    const probe = await screen.findByTestId('probe')
    await waitFor(() => expect(probe).toHaveAttribute('data-status', 'ready'))
    const exerciseId = probe.getAttribute('data-exercise') ?? ''
    expect(exerciseId).not.toBe('')
    const key = client.getQueryCache().getAll().map(q => q.queryKey).find(k => k.includes('staff-zones'))
    expect(key).toContain(exerciseId)
  })
})
