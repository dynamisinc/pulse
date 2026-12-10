/**
 * features/controller/content/publishOptions.ts
 * ---------------------------------------------------------------------------
 * The publish / schedule dialogs' side-effect options (FC-7 `PublishOptions`, FC-7a), as pure
 * state-to-wire logic. STAFF world, no UI.
 *
 * RULES (story 17, "Publish options")
 *  - "Raise alert" is UNCHECKED by default. Its headline defaults to the content headline VERBATIM
 *    (D4-010: one headline string everywhere); the kind's suggestion pre-fills the SEVERITY only,
 *    and only as a suggestion: nothing is raised unless the controller checks the box.
 *  - "Post from @{handle}" is UNCHECKED by default (D4-004). Its text is editable and starts as the
 *    headline; the live link-card preview shows the item's title and outlet.
 *  - A kind that `ownsDeliveryOptions` (weather) never gets this block: `toPublishOptions` returns
 *    `null` for it, so the call carries no options and the server resolves them from the payload
 *    `delivery` block (FC-7a). Two sets of controls cannot conflict.
 */

import type {
  ChannelContentStaffDto,
  PublishAlertOptions,
  PublishOptions,
} from '@/features/channels/contract'

export type AlertSeverity = PublishAlertOptions['severity']

export interface PublishOptionsState {
  readonly raiseAlert: boolean
  readonly alertSeverity: AlertSeverity
  /** The alert headline; empty means "use the content headline verbatim". */
  readonly alertHeadline: string
  readonly postFromOutlet: boolean
  readonly postText: string
}

/** Longest alert headline / post text the form accepts (the shell's alert bar and a post stay short). */
export const ALERT_HEADLINE_MAX = 200
export const POST_TEXT_MAX = 280

/** The initial state: nothing checked, the headline carried verbatim, the severity a suggestion. */
export function defaultPublishOptionsState(
  item: Pick<ChannelContentStaffDto, 'headline'>,
  suggestion?: { readonly severity: AlertSeverity } | null,
): PublishOptionsState {
  return {
    raiseAlert: false,
    alertSeverity: suggestion?.severity ?? 'advisory',
    alertHeadline: item.headline,
    postFromOutlet: false,
    postText: item.headline,
  }
}

/**
 * The wire options for the state, or `null` for a kind that owns its delivery options. With the
 * generic block shown the options are ALWAYS explicit (both halves null when nothing is checked),
 * so what the dialog shows is what the server does.
 */
export function toPublishOptions(
  state: PublishOptionsState,
  item: Pick<ChannelContentStaffDto, 'headline'>,
  ownsDeliveryOptions: boolean,
): PublishOptions | null {
  if (ownsDeliveryOptions) return null
  const headline = state.alertHeadline.trim()
  const text = state.postText.trim()
  return {
    alert: state.raiseAlert
      ? {
        severity: state.alertSeverity,
        // Verbatim content headline unless the controller edited it (null = the funnel uses the item's).
        headline: headline === '' || headline === item.headline ? null : headline,
        expiresScenarioTime: null,
      }
      : null,
    pairedPost: state.postFromOutlet ? { text: text === '' ? null : text } : null,
  }
}

/** Validation for the options block: the message to show, or `null` when it is fine. */
export function optionsError(state: PublishOptionsState): string | null {
  if (state.raiseAlert && state.alertHeadline.length > ALERT_HEADLINE_MAX) {
    return `The alert headline must be ${ALERT_HEADLINE_MAX} characters or fewer.`
  }
  if (state.postFromOutlet && state.postText.length > POST_TEXT_MAX) {
    return `The post text must be ${POST_TEXT_MAX} characters or fewer.`
  }
  return null
}
