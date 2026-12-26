/**
 * features/participantAdmin/groupLink/types.ts — the `/staff/group-link` contract (easy-login 15).
 * World: STAFF.
 */

export interface GroupLinkDto {
  /** `closed` and `expired` admit nobody new; people already in are unaffected. */
  readonly state: 'open' | 'closed' | 'expired'
  /** Absent when no site address is configured, or the stored copy can no longer be read. */
  readonly joinUrl?: string
  readonly qrSvgDataUri?: string
  /** The stored copy can no longer be read: only Replace gives staff an address again. */
  readonly needsReplace?: boolean
  readonly joinedCount: number
  readonly maxGuests: number
  readonly issuedAt: string
  readonly expiresAt: string
}

export interface GroupLinkStatusDto {
  /** Whether this server allows group links at all. Off: the panel does not render. */
  readonly enabled: boolean
  readonly joinLinksAvailable: boolean
  /** Why the exercise admits nobody at the moment, whatever the link's state. */
  readonly exerciseBlock?: 'notOpenYet' | 'ended'
  /** Absent until staff create one. */
  readonly link?: GroupLinkDto
}

export interface GroupLinkUpdate {
  readonly open?: boolean
  readonly maxGuests?: number
}

/** The highest limit the server takes. */
export const GROUP_LINK_HIGHEST_LIMIT = 200
