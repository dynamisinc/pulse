/**
 * features/controller/directMessages/dmModel.ts
 * ---------------------------------------------------------------------------
 * Pure rules of the staff DM page: list order, who staff may speak as, origin wording and the
 * words for every send refusal. No React.
 */

import { isAxiosError } from 'axios'
import type { StaffDmConversation, StaffDmConversationPage, StaffDmPersona } from './types'

/**
 * The loaded pages as one list: a row that moved between page reads is shown once, then
 * "Needs reply" rows come first, each group in the server's newest-first order. Only LOADED rows
 * can be lifted; the "Needs reply only" filter finds the rest.
 */
export function orderConversations(
  pages: readonly StaffDmConversationPage[],
): StaffDmConversation[] {
  const seen = new Map<string, StaffDmConversation>()
  for (const page of pages) {
    for (const row of page.items) {
      if (!seen.has(row.id)) seen.set(row.id, row)
    }
  }
  const rows = [...seen.values()]
  return [...rows.filter(row => row.needsReply), ...rows.filter(row => !row.needsReply)]
}

/** The sides of a conversation staff may speak as (never a participant-held persona). */
export function replySides(conversation: StaffDmConversation): StaffDmPersona[] {
  return conversation.personas.filter(persona => !persona.participantHeld)
}

/** Answer as the side that did not speak last, else the first side staff may use. */
export function defaultReplySide(conversation: StaffDmConversation): string | undefined {
  const sides = replySides(conversation)
  const { senderPersonaId } = conversation.lastMessage
  return (sides.find(side => side.personaId !== senderPersonaId) ?? sides[0])?.personaId
}

export function originLabel(origin: string): string {
  if (origin === 'participant') return 'Participant'
  if (origin === 'controller-as-persona') return 'Controller as persona'
  return origin
}

export function codePointLength(text: string): number {
  return [...text].length
}

export interface SendFailure {
  readonly message: string
  /** The stored id is spent: the next send must use a new one. */
  readonly retireClientMessageId: boolean
  /** What staff see about who is held may be out of date. */
  readonly refreshList: boolean
  /** The server says a participant holds the sender. */
  readonly senderHeld: boolean
}

function bodyField(data: unknown, field: 'reason' | 'error'): string | undefined {
  if (typeof data !== 'object' || data === null) return undefined
  const value = (data as Record<string, unknown>)[field]
  return typeof value === 'string' && value !== '' ? value : undefined
}

export function sendFailure(error: unknown, senderHandle: string): SendFailure {
  const failure = (
    message: string,
    extra: Partial<Omit<SendFailure, 'message'>> = {},
  ): SendFailure => ({
    message,
    retireClientMessageId: false,
    refreshList: false,
    senderHeld: false,
    ...extra,
  })

  const response = isAxiosError(error) ? error.response : undefined
  const status = response?.status
  if (status === 409) {
    const reason = bodyField(response?.data, 'reason')
    if (reason === 'participant-held-persona') {
      return failure(
        `Not sent. A participant holds @${senderHandle}, so staff cannot send as that persona. `
        + 'Choose another sender.',
        { refreshList: true, senderHeld: true },
      )
    }
    if (reason === 'message-removed') {
      return failure(
        'Not sent again. That message had already been delivered and has since been removed. '
        + 'Edit the text, or press Send to send it as a new message.',
        { retireClientMessageId: true, refreshList: true },
      )
    }
  }
  if (status === 400) {
    const detail = bodyField(response?.data, 'error') ?? 'Check the sender, recipient and text.'
    return failure(`Not sent. ${detail}`, { refreshList: true })
  }
  if (status === 429) {
    return failure('Not sent. Too many messages in a short time. Wait a moment, then send again.')
  }
  if (status === 401 || status === 403) {
    return failure('Not sent. Only a signed-in controller of this exercise can send.')
  }
  if (status === 404) {
    return failure('Not sent. Direct messages are switched off.')
  }
  return failure(
    'The send could not be confirmed. Press Send again without changing the text; the message '
    + 'will not be duplicated.',
  )
}
