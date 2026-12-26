import { useEffect } from 'react'
import { preloadWhenIdle } from '@/core/lazy/preloadWhenIdle'
import type { ChannelRegistration } from './registry'

/** Fetches the enabled channels' code in the background, so opening one shows no wait. */
export function usePreloadChannels(
  registered: readonly ChannelRegistration[],
  enabledIds: ReadonlySet<string>,
): void {
  useEffect(() => preloadWhenIdle(
    registered.flatMap(({ id, preload }) =>
      preload !== undefined && enabledIds.has(id) ? [preload] : []),
  ), [registered, enabledIds])
}
