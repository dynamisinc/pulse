/**
 * features/controller/directMessages/useLatchedError.ts
 * ---------------------------------------------------------------------------
 * The last failure of a polled read, held until a read succeeds. React Query clears `error` while
 * it refetches a query that has no data, which would blink an alert away and announce it again on
 * every poll. Held against its query key. Same rule as the participant DM page's copy in
 * `social/messages/dmQueries.ts` (not exported there, and staff code does not reach into it).
 */

import { useState } from 'react'

export function useLatchedError(
  query: {
    readonly data: unknown
    readonly error: unknown
    readonly errorUpdateCount: number
  },
  queryKey: readonly unknown[],
): unknown {
  const key = JSON.stringify(queryKey)
  const [latched, setLatched] = useState<{ key: string, error: unknown }>()
  if (query.error !== null && (latched?.key !== key || latched.error !== query.error)) {
    setLatched({ key, error: query.error })
  }
  if (query.error !== null) return query.error
  if (query.data !== undefined || query.errorUpdateCount === 0 || latched?.key !== key) return null
  return latched.error
}
