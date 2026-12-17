/**
 * test/offeredFeatures.ts
 * ---------------------------------------------------------------------------
 * A controllable stand-in for `@/core/config/offeredFeatures` (#936), so a test chooses the switch
 * state it needs instead of depending on today's values (flipping a switch must never break a
 * test). Use it as the mock factory:
 *
 *   vi.mock('@/core/config/offeredFeatures', async () =>
 *     (await import('@/test/offeredFeatures')).offeredFeaturesMock())
 *
 * Everything is ON by default. To hide something in one test:
 *
 *   hideChannels('weather')          // or several ids
 *   setScheduledPublishOffered(false)
 *
 * `resetOfferedFeatures()` (call it in `beforeEach`) turns everything back on.
 */

import type * as offered from '@/core/config/offeredFeatures'

const hidden = new Set<string>()
let scheduledPublish = true

/** The mock module: the same exports as the real one, reading the state set below. */
export function offeredFeaturesMock(): typeof offered {
  return {
    isChannelOffered: (channelId: string) => !hidden.has(channelId),
    isScheduledPublishOffered: () => scheduledPublish,
  }
}

/** Hide these channels (in addition to any already hidden). */
export function hideChannels(...channelIds: string[]): void {
  for (const id of channelIds) hidden.add(id)
}

/** Offer or hide Schedule. */
export function setScheduledPublishOffered(value: boolean): void {
  scheduledPublish = value
}

/** Everything offered again. */
export function resetOfferedFeatures(): void {
  hidden.clear()
  scheduledPublish = true
}
