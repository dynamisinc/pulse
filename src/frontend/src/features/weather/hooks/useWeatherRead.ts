/**
 * features/weather/hooks/useWeatherRead.ts
 * ---------------------------------------------------------------------------
 * The shared result mapping for the weather read hooks (story 03, #754):
 * `loading` | `ready` (`data` set) | `not-found` (the bare 404: unknown zone,
 * disabled channel) | `error` (a failed or wrong-shape read, only when there is
 * nothing to show; a failed background refetch keeps `ready`). Status, not
 * exceptions, so a page renders from it and never reaches an error boundary.
 */

import { useMemo } from 'react'
import { useQuery, type QueryKey } from '@tanstack/react-query'
import type { ChannelReadStatus } from '@/features/channels/data/contentApi'
import type { WeatherReadResult } from '../services/weatherSiteService'

export interface WeatherReadState<T> {
  readonly status: ChannelReadStatus
  /** Set when `status` is `ready`. */
  readonly data: T | undefined
  readonly isFetching: boolean
  readonly error: Error | null
  readonly refetch: () => Promise<unknown>
}

export function useWeatherRead<T>(
  queryKey: QueryKey,
  read: (signal: AbortSignal) => Promise<WeatherReadResult<T>>,
): WeatherReadState<T> {
  const { data, isError, isFetching, error, refetch } = useQuery({
    queryKey,
    queryFn: ({ signal }) => read(signal),
  })
  return useMemo(() => {
    let status: ChannelReadStatus = 'loading'
    if (data !== undefined) status = data.status === 'found' ? 'ready' : 'not-found'
    else if (isError) status = 'error'
    return {
      status,
      data: data?.status === 'found' ? data.data : undefined,
      isFetching,
      error,
      refetch,
    }
  }, [data, isError, isFetching, error, refetch])
}
