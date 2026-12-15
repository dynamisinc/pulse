/**
 * Weather-source story 03 (#754), frontend half: the mock adapter, the service
 * (404 vs error vs bad shape) and the three read hooks, plus isolation (the
 * exercise id keys the cache and is never sent).
 */

import { renderHook, waitFor } from '@testing-library/react'
import { useQueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { AxiosResponse } from 'axios'
import { useExerciseContext } from '@/core/exerciseContext'
import { api } from '@/core/services/api'
import { axiosError, makeWrapper } from '@/features/channels/data/dataTestUtils'
import { stampRead, useReadConfirmation } from '@/features/channels/data/readConfirmation'
import {
  WEATHER_SITE_EMPTY_ZONE_FIXTURE,
  WEATHER_SITE_FIXTURE,
  WEATHER_SUMMARY_FIXTURE,
  WEATHER_SUMMARY_QUIET_FIXTURE,
  WEATHER_ZONE_FIXTURES,
} from '../contract'
import { USE_MOCK_WEATHER, weatherSiteMockAdapter } from '../mocks'
import { fetchWeatherSite, fetchWeatherSummary, fetchWeatherZones } from '../services'
import { contentItemKey, contentListKey, outletsKey } from '@/features/channels/data/queryKeys'
import {
  useWeatherSite,
  useWeatherSiteKey,
  useWeatherSummary,
  useZones,
  weatherReadKey,
  weatherSiteKey,
  weatherSummaryKey,
  weatherZonesKey,
} from '.'

vi.mock('@/core/exerciseContext', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/exerciseContext')>()
  return { ...actual, useExerciseContext: vi.fn() }
})

beforeEach(() => {
  ;(useExerciseContext as Mock).mockReturnValue({ exerciseId: 'ex-1', timeZone: 'America/Chicago' })
})
afterEach(() => vi.restoreAllMocks())

const ok = (data: unknown) => Promise.resolve({ data, status: 200 } as AxiosResponse)

describe('weather mock adapter (mock mode)', () => {
  it('is on under test, and ?zone= selects a zone (default when omitted)', async () => {
    expect(USE_MOCK_WEATHER).toBe(true)
    expect(await fetchWeatherSite()).toEqual({ status: 'found', data: WEATHER_SITE_FIXTURE })
    expect(await fetchWeatherSite('harbor-point')).toEqual({
      status: 'found',
      data: WEATHER_SITE_EMPTY_ZONE_FIXTURE,
    })
    expect(await fetchWeatherSummary()).toEqual({ status: 'found', data: WEATHER_SUMMARY_FIXTURE })
    expect(await fetchWeatherSummary('harbor-point')).toEqual({
      status: 'found',
      data: WEATHER_SUMMARY_QUIET_FIXTURE,
    })
    expect(await fetchWeatherZones()).toEqual({ status: 'found', data: WEATHER_ZONE_FIXTURES })
  })

  it('an unknown zone answers a bare 404, on both reads', async () => {
    expect(await fetchWeatherSite('nowhere')).toEqual({ status: 'not-found' })
    expect(await fetchWeatherSummary('nowhere')).toEqual({ status: 'not-found' })
    expect(await fetchWeatherSite('__proto__')).toEqual({ status: 'not-found' })
  })

  it('anything else rejects 404 with a null body, and never aliases the fixtures', async () => {
    const config = { url: '/weather/other', method: 'get', headers: {} } as never
    await expect(weatherSiteMockAdapter(config)).rejects.toMatchObject({
      response: { status: 404, data: null },
    })
    const first = await fetchWeatherSite()
    if (first.status === 'found') (first.data as unknown as { products: unknown[] }).products.length = 0
    expect(WEATHER_SITE_FIXTURE.products.length).toBeGreaterThan(0)
  })
})

describe('service: 404 vs error vs bad shape', () => {
  it('a bare 404 is not-found; a 404 with a body is an error', async () => {
    vi.spyOn(api, 'get').mockRejectedValueOnce(axiosError(404, null))
    expect(await fetchWeatherSite('x')).toEqual({ status: 'not-found' })
    vi.spyOn(api, 'get').mockRejectedValueOnce(axiosError(404, '<html>bad gateway</html>'))
    await expect(fetchWeatherSite('x')).rejects.toBeDefined()
    vi.spyOn(api, 'get').mockRejectedValueOnce(axiosError(500))
    await expect(fetchWeatherSummary()).rejects.toBeDefined()
  })

  it('a wrong-shape body throws, on every read', async () => {
    vi.spyOn(api, 'get').mockImplementation(() => ok({ zone: 'north' }))
    await expect(fetchWeatherSite()).rejects.toThrow(/shape guard/)
    await expect(fetchWeatherSummary()).rejects.toThrow(/shape guard/)
    await expect(fetchWeatherZones()).rejects.toThrow(/shape guard/)
  })

  it('sends only the zone slug: no exercise id in the path or params (XC-001)', async () => {
    const get = vi.spyOn(api, 'get')
    await fetchWeatherSite('harbor-point')
    await fetchWeatherZones()
    for (const [path, config] of get.mock.calls) {
      expect(path).toMatch(/^\/weather\/(site|summary|zones)$/)
      const params = (config as { params?: unknown } | undefined)?.params
      expect(JSON.stringify([path, params])).not.toMatch(/ex-1|exercise/i)
    }
  })
})

describe('hooks', () => {
  it('useWeatherSite: loading, then ready with the site', async () => {
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(() => useWeatherSite(), { wrapper: Wrapper })
    expect(result.current.status).toBe('loading')
    await waitFor(() => expect(result.current.status).toBe('ready'))
    expect(result.current.site).toEqual(WEATHER_SITE_FIXTURE)
  })

  it('useWeatherSite: an unknown zone is not-found, with no site', async () => {
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(() => useWeatherSite('nowhere'), { wrapper: Wrapper })
    await waitFor(() => expect(result.current.status).toBe('not-found'))
    expect(result.current.site).toBeUndefined()
  })

  it('a server error and a bad-shape body are error, never ready', async () => {
    vi.spyOn(api, 'get').mockRejectedValueOnce(axiosError(500))
    const a = makeWrapper()
    const failed = renderHook(() => useWeatherSite(), { wrapper: a.Wrapper })
    await waitFor(() => expect(failed.result.current.status).toBe('error'))
    expect(failed.result.current.site).toBeUndefined()

    vi.spyOn(api, 'get').mockImplementation(() => ok({ nope: true }))
    const b = makeWrapper()
    const bad = renderHook(() => useWeatherSummary(), { wrapper: b.Wrapper })
    await waitFor(() => expect(bad.result.current.status).toBe('error'))
    expect(bad.result.current.summary).toBeUndefined()
    expect(bad.result.current.error?.message).toMatch(/shape guard/)
  })

  it('useWeatherSummary and useZones read ready', async () => {
    const { Wrapper } = makeWrapper()
    const summary = renderHook(() => useWeatherSummary('harbor-point'), { wrapper: Wrapper })
    const zones = renderHook(() => useZones(), { wrapper: Wrapper })
    await waitFor(() => expect(summary.result.current.status).toBe('ready'))
    await waitFor(() => expect(zones.result.current.status).toBe('ready'))
    expect(summary.result.current.summary).toEqual(WEATHER_SUMMARY_QUIET_FIXTURE)
    expect(zones.result.current.zones).toEqual(WEATHER_ZONE_FIXTURES)
  })

  it('caches per exercise and per zone (the exercise id keys only)', async () => {
    const { Wrapper, client } = makeWrapper()
    const { result } = renderHook(() => useWeatherSite('harbor-point'), { wrapper: Wrapper })
    await waitFor(() => expect(result.current.status).toBe('ready'))
    expect(client.getQueryData(weatherSiteKey('ex-1', 'harbor-point'))).toBeDefined()
    expect(client.getQueryData(weatherSiteKey('ex-2', 'harbor-point'))).toBeUndefined()
    expect(client.getQueryData(weatherSiteKey('ex-1', null))).toBeUndefined()
    expect(weatherZonesKey('ex-1')).not.toEqual(weatherZonesKey('ex-2'))
  })

  it('the read root matches no foundation weather key, and every read key sits under it', () => {
    const root = weatherReadKey('ex-1')
    const under = (key: readonly unknown[]) => root.every((part, i) => key[i] === part)
    expect(under(outletsKey('ex-1', 'weather'))).toBe(false)
    expect(under(contentListKey('ex-1', 'weather', {}))).toBe(false)
    expect(under(contentItemKey('ex-1', 'weather', 'weather-desk', 'x'))).toBe(false)
    expect(under(weatherSiteKey('ex-1', null))).toBe(true)
    expect(under(weatherSummaryKey('ex-1', 'harbor-point'))).toBe(true)
    expect(under(weatherZonesKey('ex-1'))).toBe(true)
  })

  it('an empty zone means the default zone, in the key and the fetch', async () => {
    const get = vi.spyOn(api, 'get')
    const { Wrapper, client } = makeWrapper()
    const site = renderHook(() => useWeatherSite(''), { wrapper: Wrapper })
    const summary = renderHook(() => useWeatherSummary(''), { wrapper: Wrapper })
    await waitFor(() => expect(site.result.current.status).toBe('ready'))
    await waitFor(() => expect(summary.result.current.status).toBe('ready'))
    expect(client.getQueryData(weatherSiteKey('ex-1', null))).toBeDefined()
    expect(client.getQueryData(weatherSummaryKey('ex-1', null))).toBeDefined()
    for (const [, config] of get.mock.calls) {
      expect((config as { params?: unknown } | undefined)?.params).toBeUndefined()
    }
  })

  it('options: onRead runs first in every read; refetchOnMount is honoured', async () => {
    const onRead = vi.fn()
    const { Wrapper } = makeWrapper() // staleTime 60 s
    const first = renderHook(() => useWeatherSite('harbor-point', { onRead }), { wrapper: Wrapper })
    await waitFor(() => expect(first.result.current.status).toBe('ready'))
    expect(onRead).toHaveBeenCalledTimes(1)
    const [signal, key] = onRead.mock.calls[0] as [unknown, unknown]
    expect(signal).toBeInstanceOf(AbortSignal)
    expect(key).toEqual(weatherSiteKey('ex-1', 'harbor-point'))
    first.unmount()

    // Default options: a fresh cache is NOT refetched on a remount.
    const plain = renderHook(() => useWeatherSite('harbor-point', { onRead }), { wrapper: Wrapper })
    await waitFor(() => expect(plain.result.current.status).toBe('ready'))
    expect(onRead).toHaveBeenCalledTimes(1)
    plain.unmount()

    // 'always': it is.
    const always = renderHook(
      () => useWeatherSite('harbor-point', { onRead, refetchOnMount: 'always' }),
      { wrapper: Wrapper },
    )
    await waitFor(() => expect(onRead).toHaveBeenCalledTimes(2))
    always.unmount()

    const summaryRead = vi.fn()
    const summary = renderHook(() => useWeatherSummary(undefined, { onRead: summaryRead }), {
      wrapper: Wrapper,
    })
    await waitFor(() => expect(summary.result.current.status).toBe('ready'))
    expect(summaryRead).toHaveBeenCalledTimes(1)
  })
})

describe('the read-confirmation recipe (README) against a failing read', () => {
  it('makes a bounded number of requests, then reports failed (never confirmed)', async () => {
    const get = vi.spyOn(api, 'get').mockRejectedValue(axiosError(500))
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(
      () => {
        const queryClient = useQueryClient()
        const queryKey = useWeatherSiteKey('harbor-point')
        const keyId = JSON.stringify(queryKey)
        const site = useWeatherSite('harbor-point', {
          onRead: (signal, key) => stampRead(queryClient, key, signal, true),
          refetchOnMount: 'always',
        })
        const confirmation = useReadConfirmation({ queryClient, queryKey, keyId, enabled: true })
        return { ...confirmation, status: site.status }
      },
      { wrapper: Wrapper },
    )
    await waitFor(() => expect(result.current.failed).toBe(true))
    await new Promise(resolve => setTimeout(resolve, 150))
    expect(get).toHaveBeenCalledTimes(1)
    expect(result.current.confirmed).toBe(false)
  })

  it('treats ?zone= as no zone in the mock', async () => {
    const config = { url: '/weather/site?zone=', method: 'get', headers: {} } as never
    await expect(weatherSiteMockAdapter(config)).resolves.toMatchObject({ status: 200 })
  })
})
