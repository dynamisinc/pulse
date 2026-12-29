/**
 * features/controller/directMessages/dmStaffService.ts
 * ---------------------------------------------------------------------------
 * The staff DM calls, through the shared axios client with the usual `USE_MOCK_DATA` transport
 * swap. No call takes an exercise id: the server derives it from the session (COR-001). Every
 * response is shape-checked and fails closed: one malformed row rejects the whole response.
 */

import { api } from '@/core/services/api'
import { USE_MOCK_DATA } from '@/core/config/mockData'
import { dmStaffMockAdapter } from './dmStaffMock'
import type {
  StaffDmConversation,
  StaffDmConversationPage,
  StaffDmFilters,
  StaffDmMessage,
  StaffDmSendRequest,
} from './types'

export const LIST_PAGE_SIZE = 25
export const THREAD_PAGE_SIZE = 50
/**
 * The limit on each HTTP attempt of a send, so a hung one ends as "could not be confirmed" and
 * keeps its id. A 401 refresh and replay can make the whole send take longer.
 */
export const SEND_TIMEOUT_MS = 25_000

const transport = USE_MOCK_DATA ? { adapter: dmStaffMockAdapter } : {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function hasStrings(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return keys.every(key => typeof value[key] === 'string')
}

function isPersona(value: unknown): boolean {
  return isRecord(value) &&
    hasStrings(value, ['personaId', 'handle', 'displayName']) &&
    typeof value.verified === 'boolean' &&
    typeof value.participantHeld === 'boolean'
}

function isConversation(value: unknown): value is StaffDmConversation {
  if (!isRecord(value) || typeof value.id !== 'string') return false
  const { personas, lastMessage } = value
  return typeof value.needsReply === 'boolean' &&
    Array.isArray(personas) && personas.length === 2 && personas.every(isPersona) &&
    isRecord(lastMessage) &&
    hasStrings(lastMessage, [
      'preview', 'senderPersonaId', 'origin', 'scenarioTime', 'wallClockTime',
    ])
}

function isMessage(value: unknown): value is StaffDmMessage {
  return isRecord(value) &&
    hasStrings(value, [
      'id', 'conversationId', 'senderPersonaId', 'body', 'scenarioTime', 'origin',
      'wallClockTime',
    ]) &&
    typeof value.sequence === 'number' &&
    (value.actingHumanId === null || typeof value.actingHumanId === 'string')
}

export async function listStaffConversations(
  filters: StaffDmFilters,
  before?: string,
): Promise<StaffDmConversationPage> {
  const { data } = await api.get<unknown>('/staff/dms/conversations', {
    ...transport,
    params: {
      limit: LIST_PAGE_SIZE,
      ...(filters.needsReply ? { needsReply: true } : {}),
      ...(filters.personaId !== '' ? { personaId: filters.personaId } : {}),
      ...(before !== undefined ? { before } : {}),
    },
  })
  if (
    !isRecord(data) || !Array.isArray(data.items) || !data.items.every(isConversation) ||
    !(data.nextBefore === null || typeof data.nextBefore === 'string')
  ) {
    throw new Error('listStaffConversations: malformed response')
  }
  return { items: data.items, nextBefore: data.nextBefore }
}

/** One page of a conversation, oldest first; `before` is an exclusive sequence. */
export async function listStaffMessages(
  conversationId: string,
  before?: number,
): Promise<StaffDmMessage[]> {
  const { data } = await api.get<unknown>(
    `/staff/dms/conversations/${encodeURIComponent(conversationId)}/messages`,
    {
      ...transport,
      params: { limit: THREAD_PAGE_SIZE, ...(before !== undefined ? { before } : {}) },
    },
  )
  if (!Array.isArray(data) || !data.every(isMessage)) {
    throw new Error('listStaffMessages: malformed response')
  }
  return [...data].sort((a, b) => a.sequence - b.sequence)
}

export async function sendStaffMessage(request: StaffDmSendRequest): Promise<StaffDmMessage> {
  const { data } = await api.post<unknown>(
    '/staff/dms/messages',
    request,
    { ...transport, timeout: SEND_TIMEOUT_MS },
  )
  if (!isMessage(data)) throw new Error('sendStaffMessage: malformed response')
  return data
}
