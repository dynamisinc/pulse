/**
 * features/channels/routing/lazyChannel.tsx
 * ---------------------------------------------------------------------------
 * A channel's root element, with its code in its own file. Most participants use one or two
 * channels, so nobody should download all of them before the first page shows (NFR-002). The
 * router fetches the enabled channels in the background, so opening one shows no wait.
 *
 * World: participant. Both states carry the exercise's brand; no COBRA, no MUI, and no wording
 * about code or updates.
 */

import { type ComponentType } from 'react'
import {
  lazySurface,
  type LazySurface,
  type LazySurfaceOptions,
} from '@/core/lazy/lazySurface'
import { ChannelLoadFailed } from './ChannelLoadFailed'
import { ChannelPending } from './ChannelPending'

export function lazyChannel(
  load: () => Promise<ComponentType>,
  options?: LazySurfaceOptions,
): LazySurface {
  return lazySurface(load, { Loading: ChannelPending, Failed: ChannelLoadFailed }, options)
}
