/**
 * features/social/messages/types.ts
 * ---------------------------------------------------------------------------
 * PARTICIPANT wire shapes for direct messages, exactly the contract in
 * `docs/features/direct-messages/implementation.md`. No staff field exists here
 * (no origin, acting human, wall-clock time or account id; XC-002). Times are
 * SCENARIO instants (COR-053).
 */

export interface DmCounterpart {
  readonly personaId: string
  readonly handle: string
  readonly displayName: string
  readonly verified: boolean
  readonly avatarUrl?: string | null
}

export interface DmLastMessage {
  readonly preview: string
  readonly scenarioTime: string
  readonly fromSelf: boolean
}

export interface DmConversation {
  readonly id: string
  readonly counterpart: DmCounterpart
  readonly lastMessage: DmLastMessage | null
  readonly unreadCount: number
}

export interface DmMessage {
  readonly id: string
  /** Per-conversation order. Never order by time: the scenario clock can freeze or jump. */
  readonly sequence: number
  readonly senderPersonaId: string
  readonly fromSelf: boolean
  readonly body: string
  readonly scenarioTime: string
}

export interface DmSendRequest {
  readonly recipientPersonaId: string
  readonly body: string
  readonly clientMessageId: string
}

/** OD-8: text only, 1,000 characters. */
export const DM_BODY_MAX = 1000
