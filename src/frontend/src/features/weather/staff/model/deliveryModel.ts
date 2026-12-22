/**
 * features/weather/staff/model/deliveryModel.ts
 * ---------------------------------------------------------------------------
 * The delivery rules of a weather product (weather-source story 11 AC "Delivery options";
 * D4-010 / D4-011; story 04 owns the server side). STAFF world, pure, no React.
 *
 *  - The alert severity is DERIVED from the product type, in one place on the server
 *    (`WeatherAlertSeverityMap`): warning -> emergency (every hazard, "for now", D4-010 #6),
 *    watch -> advisory, advisory -> info. The editor never stores a severity; it only SHOWS the
 *    mapped one, as read-only text, so a controller sees what "Raise alert" will do. A test pins
 *    this table against story 04's.
 *  - "Raise alert" is LOCKED ON for a non-cancel warning (the server rejects false there) and
 *    defaults on for everything else. A cancel clears the earlier alert and raises none, so its
 *    stored flag is false.
 *  - "Post from @WeatherDesk" defaults ON for a watch or warning and OFF for an advisory (Q2's
 *    default, implementation.md). The text defaults to the headline VERBATIM (D4-011 #10): the
 *    stored `text` is `null` until the controller edits it, so the post follows the headline.
 *    Capped at 280 code points (story 04).
 */

import type {
  WeatherDelivery,
  WeatherProductAction,
  WeatherProductType,
} from '@/features/weather/contract'
import { WEATHER_LIMITS } from '@/features/weather/contract'

export type AlertSeverity = 'emergency' | 'advisory' | 'info'

export interface AlertBand {
  readonly severity: AlertSeverity
  /** The read-only line shown beside "Raise alert". */
  readonly text: string
}

/** Product type -> alert severity (mirrors story 04; pinned by `deliveryModel.test.ts`). */
export const ALERT_BANDS: Readonly<Record<WeatherProductType, AlertBand>> = {
  warning: { severity: 'emergency', text: 'Warning — emergency band on every channel' },
  watch: { severity: 'advisory', text: 'Watch — advisory ticker' },
  advisory: { severity: 'info', text: 'Advisory — information notice' },
}

/** A warning that is not a cancel cannot switch its alert off. */
export function alertLocked(type: WeatherProductType | '', action: WeatherProductAction): boolean {
  return type === 'warning' && action !== 'cancel'
}

/** A cancel clears the earlier alert and raises none. */
export function alertSkipped(action: WeatherProductAction): boolean {
  return action === 'cancel'
}

/** The default checked state of "Post from @WeatherDesk" (Q2). */
export function defaultPostEnabled(type: WeatherProductType | ''): boolean {
  return type === 'watch' || type === 'warning'
}

/** The delivery block a product of this type and action starts with. */
export function defaultDelivery(
  type: WeatherProductType | '',
  action: WeatherProductAction,
): WeatherDelivery {
  return {
    raiseAlert: !alertSkipped(action),
    post: { enabled: defaultPostEnabled(type), text: null },
  }
}

/** What the post will say: the edited text, else the headline verbatim. */
export function effectivePostText(text: string | null, headline: string): string {
  return text ?? headline
}

export const POST_TEXT_MAX = WEATHER_LIMITS.postTextMaxCodePoints
