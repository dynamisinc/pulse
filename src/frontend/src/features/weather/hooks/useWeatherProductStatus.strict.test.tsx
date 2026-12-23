/**
 * The product page's live refresh must survive StrictMode (on in `main.tsx`), whose effect
 * cleanup / re-run must not leave the refetch scheduler disposed.
 */

import type { ReactNode } from 'react'
import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { AxiosResponse } from 'axios'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/core/services/api'
import { FakeConnection, manualFrames, summary } from '@/features/channels/data/dataTestUtils'
import { WEATHER_SITE_FIXTURE } from '../contract'
import { useWeatherProductStatus } from './useWeatherProductStatus'

vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'America/Chicago' }),
  useOptionalExerciseContext: () => undefined,
}))

afterEach(() => vi.restoreAllMocks())

const CANDIDATES = [WEATHER_SITE_FIXTURE.zone.slug]

describe('useWeatherProductStatus under StrictMode', () => {
  it('a weather stream frame still triggers a refetch when the zone is known at mount', async () => {
    let body = WEATHER_SITE_FIXTURE
    vi.spyOn(api, 'get').mockImplementation(() =>
      Promise.resolve({ data: structuredClone(body), status: 200 } as AxiosResponse))
    const connection = new FakeConnection()
    const frames = manualFrames()
    const stream = { connection, scheduleFrame: frames.scheduleFrame }
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    )
    // The `reactStrictMode` option, not a `<StrictMode>` inside the wrapper: only a root-level
    // StrictMode double-runs effects.
    const { result } = renderHook(() => useWeatherProductStatus(CANDIDATES, { stream }), {
      wrapper,
      reactStrictMode: true,
    })
    await waitFor(() => expect(result.current.status).toBe('ready'))
    // Let every mount-time read settle, so only the frame can bring the new body in.
    await act(() => new Promise(resolve => setTimeout(resolve, 100)))
    await waitFor(() => expect(client.isFetching()).toBe(0))
    body = { ...WEATHER_SITE_FIXTURE, products: [] }
    act(() => {
      connection.emit('ContentPublished', summary({ channelId: 'weather', kind: 'weather_product' }))
      frames.tick()
    })
    await waitFor(() => expect(result.current.site?.products).toEqual([]))
  })
})
