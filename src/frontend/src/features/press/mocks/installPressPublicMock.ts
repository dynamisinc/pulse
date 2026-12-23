/**
 * features/press/mocks/installPressPublicMock.ts
 * ---------------------------------------------------------------------------
 * Press adds no public route: the wire reads F06/F15 (`/outlets?channel=press`,
 * `/channels/press/content...`), and the channels mock holds no press releases. Rather than edit
 * that foundation file, a request interceptor on the shared axios client swaps the adapter for
 * PRESS reads only, and only when `USE_MOCK_PRESS` is on (dev / test).
 *
 * The adapter and its fixtures are a DYNAMIC import behind that flag, so a live build neither
 * installs this nor bundles them.
 *
 * World: participant (data only).
 */

import type { InternalAxiosRequestConfig } from 'axios'
import { api } from '@/core/services/api'
import { USE_MOCK_PRESS } from './pressMock'

/** Whether this request is a press public read the mock answers. */
function isPressRead(config: InternalAxiosRequestConfig): boolean {
  if ((config.method ?? 'get').toLowerCase() !== 'get') return false
  const url = new URL(config.url ?? '', 'http://mock.invalid')
  const [root, second] = url.pathname.split('/').filter(Boolean)
  if (root === 'channels') return second === 'press'
  const channel = (config.params as Record<string, unknown> | undefined)?.channel
  return root === 'outlets' && second === undefined && channel === 'press'
}

/**
 * The env test is written out HERE on purpose: Vite folds it within this module, so a live build
 * never emits the chunk. Behind the imported `USE_MOCK_PRESS` alone, the bundler drops the call
 * but still writes the orphaned chunk to `dist`.
 */
const loadPublicMock = import.meta.env.DEV || import.meta.env.VITE_USE_MOCK_DATA === 'true'
  ? () => import('./pressPublicMock')
  : null

let installed: number | null = null

/** Installs the interceptor once. Returns an uninstaller (tests). */
export function installPressPublicMock(): () => void {
  const load = loadPublicMock
  if (USE_MOCK_PRESS && load !== null && installed === null) {
    installed = api.interceptors.request.use(async config => {
      if (!isPressRead(config)) return config
      const { pressPublicMockAdapter } = await load()
      return { ...config, adapter: pressPublicMockAdapter }
    })
  }
  return () => {
    if (installed !== null) api.interceptors.request.eject(installed)
    installed = null
  }
}
