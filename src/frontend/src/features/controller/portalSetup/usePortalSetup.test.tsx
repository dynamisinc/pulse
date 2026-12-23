/**
 * The console's cache writes (story 16): an older read still in flight can neither overwrite a
 * command's result nor be handed back as the "latest" version.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { api } from '@/core/services/api'
import { createWrapper, makeQueryClient } from '../runSheet/runSheetTestHarness'
import {
  editPortalSetupMockResource,
  portalSetupMockAdapter,
  resetPortalSetupMock,
} from './portalSetupMock'
import { usePortalResources } from './usePortalSetup'

beforeEach(resetPortalSetupMock)
afterEach(() => vi.restoreAllMocks())

/** Loads the shelf, then starts a re-read that answers with today's rows only when released. */
async function withStaleReadInFlight() {
  const view = renderHook(() => usePortalResources(), {
    wrapper: createWrapper(makeQueryClient()),
  })
  await waitFor(() => expect(view.result.current?.query.data).toBeDefined())
  const stale = await api.get('/portal/resources', { adapter: portalSetupMockAdapter })
  let release: () => void = () => undefined
  const gate = new Promise<void>(resolve => { release = resolve })
  const get = vi.spyOn(api, 'get').mockImplementationOnce(async () => {
    await gate
    return stale
  })
  act(() => { void view.result.current.query.refetch() })
  await waitFor(() => expect(get).toHaveBeenCalled())
  return { view, release: () => release() }
}

describe('usePortalResources', () => {
  it('keeps a written result when an older read answers afterwards', async () => {
    const { view, release } = await withStaleReadInFlight()
    await act(() => view.result.current.updateList(rows => rows.slice(1)))
    await act(async () => {
      release()
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(view.result.current.query.data?.map(row => row.id)).toEqual(['mock-resource-2'])
  })

  it('reloads with a new read, not the older one already in flight', async () => {
    const { view, release } = await withStaleReadInFlight()
    editPortalSetupMockResource('mock-resource-1', { summary: 'newer' })
    await act(async () => {
      const latest = view.result.current.reload()
      release()
      expect((await latest)[0]?.summary).toBe('newer')
    })
  })
})
