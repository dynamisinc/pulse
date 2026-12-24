/**
 * features/controller/content/scheduleFailure.ts
 * ---------------------------------------------------------------------------
 * Reads why a scheduled item didn't publish (#1008). STAFF world, no UI.
 *
 * When the scheduled-publish runner can't publish an item, the server returns it to `draft`, CLEARS
 * `scheduledScenarioTime`, and stores one string in `lastError`:
 *
 *   "Scheduled publish for 2026-12-02T18:00:00Z was refused: <reason>"
 *
 * so the time it was due is only in that prefix
 * (`ContentPublishService.RecordScheduleFailureAsync`, whose exact text is pinned by
 * `ContentScheduleRunnerTests`). If the prefix is ever missing the notice still shows, without
 * the time.
 *
 * The reason is either a sentence written for staff (a publish gate, e.g. a deleted weather zone),
 * which is shown as it is, or a validator message with field paths and codes
 * ("payload.zoneSlug: unknown_zone 'x'"), which is replaced by plain words.
 */

import type { ChannelContentStaffDto } from '@/features/channels/contract'

export interface ScheduleFailure {
  /** The scenario-time instant it was due (ISO), or `null` when the server text doesn't say. */
  readonly scheduledFor: string | null
  /** Why, in plain words. Never empty. */
  readonly reason: string
}

export const OUTLET_GONE_REASON = 'Its outlet no longer exists. Choose another outlet.'
export const INVALID_DETAILS_REASON =
  'Some of its details are missing or not valid. Check its fields.'
export const SUPERSEDED_GONE_REASON =
  'The weather product it replaces is not published. Choose a published product or issue a new one.'
export const UNEXPECTED_REASON =
  'Something went wrong each time Pulse tried to publish it. Check the item, then try again.'
export const UNKNOWN_REASON = 'Pulse could not publish it. Check the item, then try again.'

const PREFIX = /^Scheduled publish for (\S+) was refused:\s*/
/** The zone gate's own sentence. It carries zone names, so it is never tested for jargon. */
const ZONE_GATE =
  /^This (?:forecast|weather product) names (?:a zone|zones) that no longer exists?:/
/** The product a weather update, upgrade or cancel replaces was retracted before it was due. */
const SUPERSEDED_GONE = /payload\.supersedesContentId: must name a published[^;]*/
/** Validator messages: a field path or a bare field name. */
const INVALID_DETAILS = /\bpayload\b|^\w+: must /
/** Field paths, codes, JSON or exception text: nothing a controller should have to read. */
const TECHNICAL =
  /\bpayload\b|\bjson\b|\w+Exception\b|\w_\w|[a-z]{2,}\.[a-z]|[{}<>[\]]|\b[a-z]+[A-Z]\w*/

function plainReason(raw: string): string {
  const text = raw.trim()
  if (ZONE_GATE.test(text)) return text

  // One refusal can hold several messages ("; "-joined), so look for each known cause.
  const outletGone = /\boutlet no longer exists\b/.test(text)
  const supersededGone = SUPERSEDED_GONE.test(text)
  const invalidDetails = INVALID_DETAILS.test(text.replace(SUPERSEDED_GONE, ''))
  if (outletGone || supersededGone || invalidDetails) {
    return [
      ...(outletGone ? [OUTLET_GONE_REASON] : []),
      ...(supersededGone ? [SUPERSEDED_GONE_REASON] : []),
      ...(invalidDetails ? [INVALID_DETAILS_REASON] : []),
    ].join(' ')
  }
  if (/\bunexpected error\b/.test(text)) return UNEXPECTED_REASON
  if (
    text === ''
    || text === 'The scheduled publish was refused.'
    || text === 'The publish is held.'
    || TECHNICAL.test(text)
  ) return UNKNOWN_REASON
  return text
}

/**
 * The failed schedule to tell staff about, or `null`. Only a DRAFT with a `lastError` has one: the
 * server clears `lastError` when the item is scheduled again or published.
 */
export function scheduleFailureOf(
  item: Pick<ChannelContentStaffDto, 'status' | 'lastError'>,
): ScheduleFailure | null {
  if (item.status !== 'draft' || item.lastError === null || item.lastError.trim() === '') return null
  const due = PREFIX.exec(item.lastError)
  const instant = due?.[1]
  return {
    scheduledFor: instant !== undefined && !Number.isNaN(Date.parse(instant)) ? instant : null,
    reason: plainReason(due ? item.lastError.slice(due[0].length) : item.lastError),
  }
}
