/**
 * features/social/messages/dmService.ts
 * ---------------------------------------------------------------------------
 * The participant DM calls, through the shared axios client with the usual
 * `USE_MOCK_DATA` transport swap (see `followService.ts`). No call takes an
 * exercise or sender id: the server derives both from the session (COR-001).
 * Every response is shape-checked and fails closed: one malformed row rejects the
 * whole response, so nothing half-formed is rendered.
 */

import { api } from '@/core/services/api'
import { USE_MOCK_DATA } from '@/core/config/mockData'
import { dmMockAdapter } from './dmMock'
import type { DmConversation, DmMessage, DmSendRequest } from './types'

/** The newest messages one thread read asks for. */
export const DM_PAGE_SIZE = 100

const transport = USE_MOCK_DATA ? { adapter: dmMockAdapter } : {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isLastMessage(value: unknown): boolean {
  if (value === null) return true
  return isRecord(value) &&
    typeof value.preview === 'string' &&
    typeof value.scenarioTime === 'string' &&
    typeof value.fromSelf === 'boolean'
}

function isConversation(value: unknown): value is DmConversation {
  if (!isRecord(value) || !isRecord(value.counterpart)) return false
  return typeof value.id === 'string' &&
    typeof value.unreadCount === 'number' &&
    isLastMessage(value.lastMessage) &&
    typeof value.counterpart.verified === 'boolean' &&
    typeof value.counterpart.personaId === 'string' &&
    typeof value.counterpart.displayName === 'string' &&
    typeof value.counterpart.handle === 'string'
}

function isMessage(value: unknown): value is DmMessage {
  return isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.sequence === 'number' &&
    typeof value.senderPersonaId === 'string' &&
    typeof value.fromSelf === 'boolean' &&
    typeof value.body === 'string' &&
    typeof value.scenarioTime === 'string'
}

export async function listConversations(): Promise<DmConversation[]> {
  const { data } = await api.get<unknown>('/dms/conversations', transport)
  if (!Array.isArray(data) || !data.every(isConversation)) {
    throw new Error('listConversations: malformed response')
  }
  return data
}

/** The newest page of one conversation, oldest first. */
export async function listMessages(conversationId: string): Promise<DmMessage[]> {
  const { data } = await api.get<unknown>(
    `/dms/conversations/${encodeURIComponent(conversationId)}/messages`,
    { ...transport, params: { limit: DM_PAGE_SIZE } },
  )
  if (!Array.isArray(data) || !data.every(isMessage)) {
    throw new Error('listMessages: malformed response')
  }
  return [...data].sort((a, b) => a.sequence - b.sequence)
}

export async function sendMessage(request: DmSendRequest): Promise<DmMessage> {
  const { data } = await api.post<unknown>('/dms/messages', request, transport)
  if (!isMessage(data)) throw new Error('sendMessage: malformed response')
  return data
}

export async function markConversationRead(
  conversationId: string,
  upToSequence: number,
): Promise<void> {
  await api.post(
    `/dms/conversations/${encodeURIComponent(conversationId)}/read`,
    { upToSequence },
    transport,
  )
}
