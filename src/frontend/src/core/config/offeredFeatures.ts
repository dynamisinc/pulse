/**
 * core/config/offeredFeatures.ts
 * ---------------------------------------------------------------------------
 * THE ONE PLACE that switches unfinished features out of the staff UI (#936). Each switch hides
 * controls; none deletes code, data or routes, and the server is unchanged. To turn a feature back
 * on, change its line below: no other file and no test needs to change.
 *
 * Today's switches (set for the 12 Jan 2027 demo):
 *  - Press channel: hidden. Exercise Settings does not offer its checkbox or outlet name (unless
 *    an exercise already has the channel on, so a planner can switch it off), Channel content
 *    offers no Press release kind, and the Evaluator World view shows no Press label.
 *    Participants were already kept out of a switched-off channel by the server and the
 *    participant router. The portal's Press Room module belongs to this channel, so the portal
 *    shows it only in an exercise that already has Press on; in an exercise with Press off,
 *    Portal setup lists it as not available.
 *  - Portal: offered (Tom, 24 Dec 2026, for the January training). Its December stories are merged
 *    except 21 (evergreen filler) and 23 (conformance). Exercise Settings offers its checkbox; the
 *    console offers Portal setup and the Top Stories board; the Evaluator World view (a mock-only
 *    route today) shows its tab. Participants see the portal only in an exercise with Portal on.
 *  - Direct messages (staff page, not a channel but switched the same way): hidden until
 *    sign-off. The server has its own switch: while that is off the page stays absent anyway.
 *  - Weather: offered (its stories have landed), so it is not listed below.
 *  - Scheduled publish: offered (its switch below is on) since the scheduled-publish runner
 *    (#701 / PR #817) merged. An item publishes when a live exercise's scenario clock reaches its
 *    scheduled time.
 *
 * Callers ask through the two functions, never the constants, so a later server-driven flag
 * system can replace the inside of this file without touching a page. Tests that need a switch in
 * a particular state mock this module (see `src/test/offeredFeatures.ts`); no test pins the values
 * below. World-neutral: no UI, no feature imports.
 */

/** Channel ids switched out of the staff UI. A channel not listed here is offered. */
const HIDDEN_CHANNELS: readonly string[] = ['press', 'direct-messages']

/** Whether staff may schedule content to publish at a scenario time. */
const SCHEDULED_PUBLISH_OFFERED = true

/**
 * Whether the staff UI offers `channelId` (its settings checkbox, its content kinds, its evaluator
 * views). Unknown ids are offered: the switch only ever hides what it names.
 */
export function isChannelOffered(channelId: string): boolean {
  return !HIDDEN_CHANNELS.includes(channelId)
}

/** Whether the staff UI offers Schedule on channel content. */
export function isScheduledPublishOffered(): boolean {
  return SCHEDULED_PUBLISH_OFFERED
}
