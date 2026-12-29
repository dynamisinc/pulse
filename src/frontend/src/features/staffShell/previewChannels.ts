/**
 * features/staffShell/previewChannels.ts
 * ---------------------------------------------------------------------------
 * The channel code "Preview as participant" loads (exercise-portal story 24).
 *
 * A preview is opened over a staff surface that may hold unsaved input, so these
 * never reload the page when a file is gone (a deploy removes old files): the
 * stage shows the participant "didn't load" state with its retry instead. They
 * are also fetched ahead while a preview-capable surface is open.
 */

import { preloadWhenIdle } from '@/core/lazy/preloadWhenIdle'
// Not from the routing barrel: that barrel reaches `previewContext`, which imports this file.
import { lazyChannel } from '@/features/channels/routing/lazyChannel'

const NO_RELOAD = { reloadOnFailure: false } as const

// The channels load on demand, as they do for participants, so they stay out of the staff
// chunk. Each comes from its component file, never its `index`: registering channels (and the
// press dev mock) is `App.tsx`'s job, and the lazy `index` files do not export the component.
// The portal's modules register themselves on import, so they load with it.
export const PortalChannel = lazyChannel(async () => {
  const [{ PortalChannel: Channel }] = await Promise.all([
    import('@/features/portal/PortalChannel'),
    import('@/features/portal/modules'),
  ])
  return Channel
}, NO_RELOAD)
export const NewsChannel = lazyChannel(
  () => import('@/features/news/NewsChannel').then(m => m.NewsChannel),
  NO_RELOAD,
)
export const WeatherChannel = lazyChannel(
  () => import('@/features/weather/WeatherChannel').then(m => m.WeatherChannel),
  NO_RELOAD,
)
export const PressChannel = lazyChannel(async () => {
  const [{ PressChannel: Channel }] = await Promise.all([
    import('@/features/press/PressChannel'),
    import('@/features/press/skin'),
  ])
  return Channel
}, NO_RELOAD)

/** Fetches the preview's channels while idle. Returns a function that stops it. */
export function preloadPreviewChannels(): () => void {
  return preloadWhenIdle(
    [PortalChannel, NewsChannel, WeatherChannel, PressChannel].map(channel => channel.preload),
  )
}
