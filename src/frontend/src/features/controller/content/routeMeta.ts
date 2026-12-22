/**
 * features/controller/content/routeMeta.ts
 * ---------------------------------------------------------------------------
 * The authoring surface's route metadata: the ONE place its suggested path, id, label and roles
 * live, so the staff route registry entry (orchestrator-owned) and the run sheet's Preview link
 * agree. STAFF world, no UI.
 *
 * `allowedRoles` mirrors the server: the content READS (list, get, preview) are open to any
 * assigned staff role (`EngineCockpitStaffAuthorizationFilter`); every WRITE is controller-only
 * (`EngineCockpitControllerRoleFilter`). So controllers, evaluators and planners may open the
 * surface; only a controller sees any mutating control (`useCanControl()`).
 *
 * The launcher line names only what the surface offers (#936): a channel or Schedule switched out
 * in `core/config/offeredFeatures` is left out of it.
 */

import { isChannelOffered, isScheduledPublishOffered } from '@/core/config/offeredFeatures'

/** The content channels, as the launcher line words them, in its order. */
const CHANNEL_WORDS: readonly (readonly [id: string, word: string])[] = [
  ['news', 'news'],
  ['press', 'press'],
  ['weather', 'weather'],
]

/** "a", "a and b", "a, b and c". */
function listWords(words: readonly string[]): string {
  if (words.length <= 1) return words.join('')
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`
}

/**
 * The launcher line for the surface, built from the switches: e.g. "Write, schedule, publish and
 * correct news, press and weather content." with everything offered.
 */
export function contentAuthoringDescription(): string {
  const verbs = ['Write', ...(isScheduledPublishOffered() ? ['schedule'] : []), 'publish', 'correct']
  const channels = CHANNEL_WORDS.filter(([id]) => isChannelOffered(id)).map(([, word]) => word)
  const what = channels.length > 0 ? `${listWords(channels)} content` : 'channel content'
  return `${listWords(verbs)} ${what}.`
}

export const CONTENT_AUTHORING_ROUTE = {
  id: 'channel-content',
  path: '/staff/content',
  label: 'Channel content',
  allowedRoles: ['controller', 'evaluator', 'planner'],
  group: 'conduct',
  description: contentAuthoringDescription(),
} as const
