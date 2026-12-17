/**
 * features/controller/avatarLibrary/useAuthedImageUrl.ts
 * ---------------------------------------------------------------------------
 * Loads an image that sits behind STAFF BEARER AUTH as an object URL (persona-management story 05,
 * #57). The avatar-library image route is staff-only and staff auth is bearer-only (no cookie), so
 * a plain `<img src>` would 401. In live mode this fetches the bytes through the shared axios
 * instance (`core/services/api`, which attaches the bearer and refreshes silently) with
 * `responseType: 'blob'` and hands back `URL.createObjectURL(blob)`.
 *
 *   const { url, status } = useAuthedImageUrl(item.url, cache)
 *
 * `status` is `loading` | `ready` | `error`; the caller shows the label while loading and words on
 * error. In MOCK mode (`USE_MOCK_DATA`) the url is a same-origin `/mock-media` file and is returned
 * as is, `ready` at once.
 *
 * Lifetime: without `cache`, the object URL is revoked when the component unmounts or `url`
 * changes. With a `cache` (a `Map` the HOST owns, keyed by `url`), a fetched URL is stored there so
 * remounting tiles (tab switches) never refetch; the host then revokes the cache's URLs on its own
 * unmount (`revokeAll`). A result that arrives after this component unmounted is still stored in
 * the cache (not discarded), and a duplicate for a key already cached is revoked and the cached
 * URL reused.
 *
 * A server url of `/api/...` is requested without the `/api` prefix, because the shared client's
 * base URL already supplies it.
 */

import { useEffect, useState } from 'react'
import { api } from '@/core/services/api'
import { USE_MOCK_DATA } from '@/core/config/mockData'

export type AuthedImageStatus = 'loading' | 'ready' | 'error'

export interface AuthedImage {
  readonly url: string | undefined
  readonly status: AuthedImageStatus
}

/** A host-owned cache of object URLs keyed by source url. */
export type AuthedImageCache = Map<string, string>

/** Revokes every object URL in `cache` and empties it. */
export function revokeAll(cache: AuthedImageCache): void {
  for (const objectUrl of cache.values()) URL.revokeObjectURL(objectUrl)
  cache.clear()
}

function requestPath(url: string): string {
  return url.startsWith('/api/') ? url.slice('/api'.length) : url
}

export function useAuthedImageUrl(
  sourceUrl: string | undefined,
  cache?: AuthedImageCache,
): AuthedImage {
  // Settled results by source url; derived state, no synchronous setState in effects.
  const [settled, setSettled] = useState<{
    readonly source: string
    readonly url?: string
    readonly failed?: true
  } | undefined>(undefined)

  useEffect(() => {
    if (sourceUrl === undefined || USE_MOCK_DATA || cache?.has(sourceUrl) === true) return
    let cancelled = false
    let created: string | undefined
    api.get<Blob>(requestPath(sourceUrl), { responseType: 'blob' })
      .then(response => {
        const objectUrl = URL.createObjectURL(response.data)
        if (cache !== undefined) {
          // A host cache outlives this component: keep a result that lands after unmount (fast tab
          // switching then never refetches). If a concurrent fetch already filled the key, keep
          // that one and release ours, so the cache never holds two object URLs for one key.
          const existing = cache.get(sourceUrl)
          if (existing !== undefined) URL.revokeObjectURL(objectUrl)
          else cache.set(sourceUrl, objectUrl)
          if (!cancelled) setSettled({ source: sourceUrl, url: existing ?? objectUrl })
          return
        }
        if (cancelled) {
          URL.revokeObjectURL(objectUrl)
          return
        }
        created = objectUrl
        setSettled({ source: sourceUrl, url: objectUrl })
      })
      .catch(() => {
        if (!cancelled) setSettled({ source: sourceUrl, failed: true })
      })
    return () => {
      cancelled = true
      if (created !== undefined) URL.revokeObjectURL(created)
    }
  }, [sourceUrl, cache])

  if (sourceUrl === undefined) return { url: undefined, status: 'error' }
  if (USE_MOCK_DATA) return { url: sourceUrl, status: 'ready' }
  const cached = cache?.get(sourceUrl)
  if (cached !== undefined) return { url: cached, status: 'ready' }
  if (settled?.source === sourceUrl) {
    if (settled.url !== undefined) return { url: settled.url, status: 'ready' }
    if (settled.failed === true) return { url: undefined, status: 'error' }
  }
  return { url: undefined, status: 'loading' }
}
