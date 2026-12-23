/**
 * The console's cache writes (story 16): an older read still in flight can neither overwrite a
 * command's result nor be handed back as the "latest" version.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { UseQueryResult } from '@tanstack/react-query'
import { api } from '@/core/services/api'
import { createWrapper, makeQueryClient } from '../runSheet/runSheetTestHarness'
import {
  editPortalSetupMockConfig,
  editPortalSetupMockResource,
  portalSetupMockAdapter,
  resetPortalSetupMock,
} from './portalSetupMock'
import { usePortalConfig, usePortalResources } from './usePortalSetup'

beforeEach(resetPortalSetupMock)
afterEach(() => vi.restoreAllMocks())

/** Holds the next GET until released, then answers with what `answer` resolves to. */
function holdNextGet(answer: () => Promise<unknown>) {
  let release: () => void = () => undefined
  const gate = new Promise<void>(resolve => { release = resolve })
  const get = vi.spyOn(api, 'get').mockImplementationOnce((async () => {
    await gate
    return answer()
  }) as never)
  return { get, release: () => release() }
}

const settle = () => new Promise(resolve => setTimeout(resolve, 20))

interface Reloadable {
  query: UseQueryResult<unknown>
  reload: () => Promise<unknown>
}

/** Loads a hook's data, then starts a reload that will answer with today's data when released. */
async function withStaleReload<H extends Reloadable>(hook: () => H, url: string) {
  const view = renderHook(hook, { wrapper: createWrapper(makeQueryClient()) })
  await waitFor(() => expect(view.result.current?.query.data).toBeDefined())
  const stale = await api.get(url, { adapter: portalSetupMockAdapter })
  const { get, release } = holdNextGet(async () => stale)
  const pending = view.result.current.reload() as ReturnType<H['reload']>
  await vi.waitFor(() => expect(get).toHaveBeenCalled())
  return { view, release, pending }
}

/** Loads a hook's data, then starts a re-read that answers with today's data when released. */
async function withStaleReadInFlight<T extends { query: UseQueryResult<unknown> }>(
  hook: () => T,
  url: string,
) {
  const view = renderHook(hook, { wrapper: createWrapper(makeQueryClient()) })
  await waitFor(() => expect(view.result.current?.query.data).toBeDefined())
  const stale = await api.get(url, { adapter: portalSetupMockAdapter })
  const { get, release } = holdNextGet(async () => stale)
  act(() => { void view.result.current.query.refetch() })
  await waitFor(() => expect(get).toHaveBeenCalled())
  return { view, release }
}

const resourcesInFlight = () =>
  withStaleReadInFlight(() => usePortalResources(), '/portal/resources')
const configInFlight = () => withStaleReadInFlight(() => usePortalConfig(), '/portal/config')

describe('usePortalResources', () => {
  it('keeps a write made while a reload was on the wire', async () => {
    const { view, release, pending } = await withStaleReload(
      () => usePortalResources(), '/portal/resources')
    await act(() => view.result.current.updateList(rows => rows.slice(1)))
    await act(async () => {
      release()
      expect(await pending).toHaveLength(2)
      await settle()
    })
    expect(view.result.current.query.data?.map(row => row.id)).toEqual(['mock-resource-2'])
  })

  it('keeps the later of two overlapping reloads', async () => {
    const { view, release, pending } = await withStaleReload(
      () => usePortalResources(), '/portal/resources')
    editPortalSetupMockResource('mock-resource-1', { summary: 'newer' })
    await act(async () => {
      await view.result.current.reload()
      release()
      await pending
      await settle()
    })
    expect(view.result.current.query.data?.[0]?.summary).toBe('newer')
  })

  it('keeps a written result when an older read answers afterwards', async () => {
    const { view, release } = await resourcesInFlight()
    await act(() => view.result.current.updateList(rows => rows.slice(1)))
    await act(async () => {
      release()
      await settle()
    })
    expect(view.result.current.query.data?.map(row => row.id)).toEqual(['mock-resource-2'])
  })

  it('reloads with a new read, which an older one cannot undo', async () => {
    const { view, release } = await resourcesInFlight()
    editPortalSetupMockResource('mock-resource-1', { summary: 'newer' })
    await act(async () => {
      expect((await view.result.current.reload())[0]?.summary).toBe('newer')
      release()
      await settle()
    })
    expect(view.result.current.query.data?.[0]?.summary).toBe('newer')
  })

  it('resolves a reload with the server\'s rows when the list is written meanwhile', async () => {
    const view = renderHook(() => usePortalResources(), {
      wrapper: createWrapper(makeQueryClient()),
    })
    await waitFor(() => expect(view.result.current?.query.data).toBeDefined())
    editPortalSetupMockResource('mock-resource-1', { summary: 'newer' })
    const { get, release } = holdNextGet(
      () => api.get('/portal/resources', { adapter: portalSetupMockAdapter }),
    )
    await act(async () => {
      const latest = view.result.current.reload()
      // The write has to land while the read is on the wire, or it cancels nothing.
      await vi.waitFor(() => expect(get).toHaveBeenCalled())
      await view.result.current.updateList(rows => rows)
      release()
      expect((await latest)[0]?.summary).toBe('newer')
    })
  })
})

describe('usePortalConfig', () => {
  it('keeps a save made while a reload was on the wire', async () => {
    const { view, release, pending } = await withStaleReload(
      () => usePortalConfig(), '/portal/config')
    const current = view.result.current.query.data
    if (!current) throw new Error('no config')
    await act(() => view.result.current.setConfig({ ...current, portalName: 'Saved' }))
    await act(async () => {
      release()
      expect((await pending).portalName).toBe(current.portalName)
      await settle()
    })
    expect(view.result.current.query.data?.portalName).toBe('Saved')
  })

  it('keeps the later of two overlapping reloads', async () => {
    const { view, release, pending } = await withStaleReload(
      () => usePortalConfig(), '/portal/config')
    editPortalSetupMockConfig({ portalName: 'Newer' })
    await act(async () => {
      await view.result.current.reload()
      release()
      await pending
      await settle()
    })
    expect(view.result.current.query.data?.portalName).toBe('Newer')
  })

  it('keeps a saved config when an older read answers afterwards', async () => {
    const { view, release } = await configInFlight()
    const current = view.result.current.query.data
    if (!current) throw new Error('no config')
    await act(() => view.result.current.setConfig({ ...current, portalName: 'Saved' }))
    await act(async () => {
      release()
      await settle()
    })
    expect(view.result.current.query.data?.portalName).toBe('Saved')
  })

  it('reloads with a new read, which an older one cannot undo', async () => {
    const { view, release } = await configInFlight()
    editPortalSetupMockConfig({ portalName: 'Newer' })
    await act(async () => {
      expect((await view.result.current.reload()).portalName).toBe('Newer')
      release()
      await settle()
    })
    expect(view.result.current.query.data?.portalName).toBe('Newer')
  })
})
