/**
 * features/press/composer/publish/publishText.ts
 * ---------------------------------------------------------------------------
 * The wire's words for the publish panel (press-room story 08): the reasons release is
 * blocked, the refusals (never a raw server string, NFR-004) and the cross-post outcomes.
 *
 * World: participant. No UI.
 */

import type { PairedPostStatus } from './publishApi'

/** D4-004: the most code points of cross-post text. */
export const CROSS_POST_MAX = 280

export const codePoints = (text: string): number => Array.from(text).length

/** The default post text: the headline, cut at a code-point boundary. */
export const defaultPostText = (headline: string): string =>
  Array.from(headline.trim()).slice(0, CROSS_POST_MAX).join('').trimEnd()

export type ActionKind = 'publish' | 'schedule' | 'unschedule'

export const UNSAVED_REASON = 'Your latest changes are not saved yet. Fix that before releasing.'
export const COOLING_REASON = 'Wait a few seconds before releasing again.'
export const NO_TIME_REASON = 'Choose the date and time the embargo lifts.'
export const PAST_TIME_REASON = 'That time has passed. Choose a time later than now.'
export const TOO_LONG_REASON = `Shorten the social post to ${CROSS_POST_MAX} characters or fewer.`
export const NOT_SAVED_PROBLEM =
  'Your latest changes could not be saved, so nothing was sent.'
export const CHANGED_PROBLEM =
  'This release changed since you reviewed it. Nothing was sent. Check it, then try again.'
export const UNCONFIRMED_PROBLEM =
  'The wire did not answer, so this may or may not have gone out. Check the release before you try again.'
/** Story 06's participant 409 on a publish of a release that is already waiting. */
export const PENDING_PROBLEM = 'Not published: this release is waiting for approval.'
export const UPLOADING_REASON = 'An attachment is still uploading. Wait for it to finish.'
export const UNCONFIRMED_POST = 'Social post: not confirmed. Check Social.'
export const UNCONFIRMED_SCHEDULED_POST
  = 'Social post: not confirmed. If it was kept, it goes out when the embargo lifts.'
export const NO_POST_MADE = 'No social post was made.'
export const NOT_SENT_PROBLEM = 'The wire did not answer. Nothing was sent. Try again.'

export const NO_SOCIAL_ACCOUNT_WARNING =
  'There is no social account to post from, so the social post will be skipped.'
/** Story 06 keeps what was asked on the request and applies it on approval. */
export const KEPT_FOR_APPROVAL_NOTE =
  'Your timing and social post choices are kept and applied if it is approved.'
export const CHANGE_NEEDS_APPROVAL_NOTE =
  'The approval covers the release as submitted: a later change needs a new approval.'

/**
 * A refusal while an earlier request's outcome is unknown: "nothing was sent" is only true of
 * this try, and must not read as settling the other one.
 */
export function duringDoubt(text: string): string {
  if (!/nothing was sent\./i.test(text)) return text
  const thisTry = text
    .replace(/, so nothing was sent\./, '. This try was not sent.')
    .replace('Nothing was sent.', 'This try was not sent.')
    .replace(/ Try again\.$/, '')
  return `${thisTry} The earlier one may still have gone out; check the release before you try again.`
}

/**
 * Story 05's 400 messages (`ReleasePublishService`) that the author can act on, matched by a
 * stable phrase and said in the wire's words. Anything else gets the general sentence.
 */
const KNOWN_400: readonly (readonly [phrase: string, text: string])[] = [
  [
    'at most 280 characters',
    `The social post is too long. ${TOO_LONG_REASON} Nothing was sent.`,
  ],
  ['earlier than the current scenario time', `${PAST_TIME_REASON} Nothing was sent.`],
  [
    'scenarioTime must be',
    'The embargo time could not be read. Choose it again. Nothing was sent.',
  ],
]

/** A refusal, by status, in the wire's voice. */
export function refusalText(
  status: number | null,
  retryAfterMs: number | null,
  detail: string | null = null,
): string {
  switch (status) {
    case 400:
      return KNOWN_400.find(([phrase]) => detail?.includes(phrase))?.[1] ?? 'The wire could not accept this. Check the headline, the time and the social post. Nothing was sent.'
    case 401:
    case 403:
    case 404:
      return 'Your account cannot release this right now. Nothing was sent.'
    case 409:
      return detail?.includes(PENDING_PROBLEM) ? PENDING_PROBLEM : CHANGED_PROBLEM
    case 423:
    case 503:
      return 'Releasing is paused right now. Nothing was sent. Try again shortly.'
    case 429: {
      const seconds = retryAfterMs === null ? null : Math.max(1, Math.ceil(retryAfterMs / 1000))
      return 'You are releasing faster than the wire allows. Nothing was sent. '
        + (seconds === null ? 'Wait a few seconds, then try again.' : `Wait ${seconds} second${seconds === 1 ? '' : 's'}, then try again.`)
    }
    default:
      return 'The wire did not accept this. Nothing was sent.'
  }
}

/** What happened to the social post, or null when none was asked for. */
export function pairedPostText(
  status: PairedPostStatus | 'unconfirmed' | 'unconfirmed_scheduled' | 'not_made',
  handle: string | null,
): string | null {
  const from = handle ?? 'your social account'
  switch (status) {
    case 'unconfirmed': return UNCONFIRMED_POST
    case 'not_made': return NO_POST_MADE
    case 'unconfirmed_scheduled': return UNCONFIRMED_SCHEDULED_POST
    case 'posted': return `Social post: posted from ${from}.`
    case 'skipped': return 'Social post: skipped. It was not posted. The release is not affected.'
    case 'failed': return 'Social post: failed. The release is still out; you can share its link from Social.'
    case 'scheduled': return 'Social post: goes out when the embargo lifts.'
    case 'none': return null
  }
}
