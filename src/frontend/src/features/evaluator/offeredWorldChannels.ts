/**
 * features/evaluator/offeredWorldChannels.ts
 * ---------------------------------------------------------------------------
 * Which participant-stage tabs the Evaluator dashboard offers (#936). The World view and Replay
 * show a Portal tab only while the Portal channel is offered (`core/config/offeredFeatures`);
 * Pulse (social) is always there. STAFF world, no UI.
 */

import { isChannelOffered } from '@/core/config/offeredFeatures'
import type { WorldChannel } from './types'

/** Whether a stage tab is offered: Pulse always, Portal only when its channel is. */
export function isWorldChannelOffered(channel: WorldChannel): boolean {
  return channel === 'pulse' || isChannelOffered('portal')
}

/** `channel` when it is offered, otherwise Pulse (the tab every stage has). */
export function offeredWorldChannel(channel: WorldChannel): WorldChannel {
  return isWorldChannelOffered(channel) ? channel : 'pulse'
}
