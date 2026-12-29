/**
 * features/controller/directMessages/types.ts
 * ---------------------------------------------------------------------------
 * STAFF wire shapes for direct messages (story 05), exactly the staff rows of
 * `docs/features/direct-messages/implementation.md`. Separate from the participant DM types on
 * purpose: these carry origin, acting human and wall-clock time, which no participant type may
 * have (XC-002).
 */

export interface StaffDmPersona {
  readonly personaId: string
  readonly handle: string
  readonly displayName: string
  readonly verified: boolean
  /** A participant holds this persona: staff never send as it. */
  readonly participantHeld: boolean
}

export type StaffDmOrigin = 'participant' | 'controller-as-persona'

export interface StaffDmLastMessage {
  readonly preview: string
  readonly senderPersonaId: string
  readonly origin: string
  readonly scenarioTime: string
  readonly wallClockTime: string
}

export interface StaffDmConversation {
  readonly id: string
  readonly personas: readonly [StaffDmPersona, StaffDmPersona]
  readonly lastMessage: StaffDmLastMessage
  readonly needsReply: boolean
}

export interface StaffDmConversationPage {
  readonly items: readonly StaffDmConversation[]
  readonly nextBefore: string | null
}

export interface StaffDmMessage {
  readonly id: string
  readonly conversationId: string
  /** Per-conversation order. Never order by time: the scenario clock can freeze or jump. */
  readonly sequence: number
  readonly senderPersonaId: string
  readonly body: string
  readonly scenarioTime: string
  /** `participant` or `controller-as-persona`. */
  readonly origin: string
  readonly actingHumanId: string | null
  readonly wallClockTime: string
}

export interface StaffDmSendRequest {
  readonly senderPersonaId: string
  readonly recipientPersonaId: string
  readonly body: string
  /** One per attempt, reused on retry so a resend is never duplicated. */
  readonly clientMessageId: string
}

export interface StaffDmFilters {
  readonly needsReply: boolean
  /** Empty = every persona. */
  readonly personaId: string
}

/** OD-8: text only, 1,000 characters (counted in code points, as the server does). */
export const STAFF_DM_BODY_MAX = 1000
