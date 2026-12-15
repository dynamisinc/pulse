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

/**
 * Optional behaviour a layering story (08, 10) adds; omitted = the plain read.
 * - `onRead(signal, queryKey)`: called FIRST in every `queryFn` run, before the request. Story 08
 *   passes `(signal, key) => stampRead(queryClient, key, signal, true)` (channels
 *   `readConfirmation.ts`) so it can fail closed on a cached site.
 * - `refetchOnMount`: defaults to React Query's (`true`: refetch only when stale); 08 passes
 *   `'always'`, as `useContentItem` does.
 */
export interface WeatherReadOptions {
  readonly onRead?: (signal: AbortSignal, queryKey: QueryKey) => void
  readonly refetchOnMount?: boolean | 'always'
}

export function useWeatherRead<T>(
  queryKey: QueryKey,
  read: (signal: AbortSignal) => Promise<WeatherReadResult<T>>,
  options: WeatherReadOptions = {},
): WeatherReadState<T> {
  const { onRead, refetchOnMount } = options
  const { data, isError, isFetching, error, refetch } = useQuery({
    queryKey,
    queryFn: ({ signal }) => {
      onRead?.(signal, queryKey)
      return read(signal)
    },
    ...(refetchOnMount === undefined ? {} : { refetchOnMount }),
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
