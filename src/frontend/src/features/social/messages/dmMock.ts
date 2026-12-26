/**
 * features/social/messages/dmMock.ts
 * ---------------------------------------------------------------------------
 * The dev/test stand-in for the DM API (only reached when `USE_MOCK_DATA`). It
 * answers the contract's four participant routes from an in-memory store seeded
 * with D1 §7's Newsline 7 verification exchange for the mock participant
 * (`persona-dreyes_fh`), plus two quieter conversations. It mirrors the server
 * rules the UI depends on: tag stripping, the 1,000 code point limit,
 * `clientMessageId` idempotency, 404 when switched off, 403 when not eligible.
 * The fixtures are timed back from `scenarioNow()` when first asked for, so they
 * share one timeline with new messages, and the list is ordered by a
 * last-activity counter (the server's `LastMessageWallClock`), never by scenario
 * time, which can jump or freeze. The `mockDm*` controls exist for tests.
 */

import { AxiosError, type AxiosAdapter, type AxiosResponse } from 'axios'
import { registerSessionReset } from '@/core/auth/sessionReset'
import { scenarioNow } from '@/core/clock'
import { personaById } from '@/features/personas'
import { sanitizeText } from '../services/sanitize'
import { DM_BODY_MAX, type DmConversation, type DmMessage } from './types'

interface MockMessage {
  readonly id: string
  readonly sequence: number
  readonly fromSelf: boolean
  readonly body: string
  readonly scenarioTime: string
  readonly clientMessageId?: string
}

interface MockConversation {
  readonly id: string
  readonly counterpartId: string
  readonly messages: MockMessage[]
  lastRead: number
  /** Higher = more recently written to. */
  activity: number
}

/** The mock session's bound persona (`core/auth/mockSession.ts`). */
const SELF_ID = 'persona-dreyes_fh'

function seedMessages(
  conversationId: string,
  lines: ReadonlyArray<readonly [minutesAgo: number, fromSelf: boolean, body: string]>,
): MockMessage[] {
  const now = scenarioNow().getTime()
  return lines.map(([minutesAgo, fromSelf, body], index) => ({
    id: `${conversationId}-${index + 1}`,
    sequence: index + 1,
    fromSelf,
    body,
    scenarioTime: new Date(now - minutesAgo * 60_000).toISOString(),
  }))
}

function seed(): MockConversation[] {
  return [
    {
      id: 'dm-newsline7',
      counterpartId: 'persona-newsline7',
      lastRead: 3,
      activity: 3,
      messages: seedMessages('dm-newsline7', [
        [16, false, 'Hi Dana — Newsline 7 assignment desk. Can you confirm the advisory ' +
          'zones for our 6 PM broadcast?'],
        [15, false, 'Also — is the "chemical spill" post going around accurate?'],
        [9, true, 'Advisory covers Zones 2–4 only. The spill post is false — it\'s not ' +
          'from the real utility account (no verification mark). Official guidance: ' +
          'fulco.gov/water.'],
        [3, false, 'Great, quoting that. Thanks.'],
      ]),
    },
    {
      id: 'dm-mvega',
      counterpartId: 'persona-mvega_fh',
      lastRead: 1,
      activity: 2,
      messages: seedMessages('dm-mvega', [
        [40, false, 'Thank you!! Sharing with the block group.'],
      ]),
    },
    {
      id: 'dm-fulcoem',
      counterpartId: 'persona-fulcoem',
      lastRead: 1,
      activity: 1,
      messages: seedMessages('dm-fulcoem', [
        [120, false, 'Advisory template is in the shared drive.'],
      ]),
    },
  ]
}

interface MockState {
  /** Seeded on first use, once the exercise clock is running. */
  conversations: MockConversation[] | undefined
  enabled: boolean
  eligible: boolean
  failingSends: number
}

function initialState(): MockState {
  return { conversations: undefined, enabled: true, eligible: true, failingSends: 0 }
}

let state = initialState()

function conversations(): MockConversation[] {
  state.conversations ??= seed()
  return state.conversations
}

export function resetDmMock(): void {
  state = initialState()
}
registerSessionReset(resetDmMock, import.meta.hot)

export function mockDmConfigure(
  patch: Partial<Pick<MockState, 'enabled' | 'eligible' | 'failingSends'>>,
): void {
  Object.assign(state, patch)
}

function conversationWith(counterpartId: string): MockConversation {
  let found = conversations().find(c => c.counterpartId === counterpartId)
  if (found === undefined) {
    found = { id: `dm-${counterpartId}`, counterpartId, messages: [], lastRead: 0, activity: 0 }
    conversations().push(found)
  }
  return found
}

function append(
  conversation: MockConversation,
  body: string,
  fromSelf: boolean,
  clientMessageId?: string,
): MockMessage {
  const sequence = (conversation.messages.at(-1)?.sequence ?? 0) + 1
  const message: MockMessage = {
    id: `${conversation.id}-${sequence}`,
    sequence,
    fromSelf,
    body,
    scenarioTime: scenarioNow().toISOString(),
    ...(clientMessageId !== undefined ? { clientMessageId } : {}),
  }
  conversation.messages.push(message)
  conversation.activity = Math.max(...conversations().map(c => c.activity)) + 1
  return message
}

/** Simulates a message arriving from `counterpartId`. */
export function mockDmReceive(counterpartId: string, body: string): void {
  append(conversationWith(counterpartId), body, false)
}

function toWire(conversation: MockConversation, message: MockMessage): DmMessage {
  return {
    id: message.id,
    sequence: message.sequence,
    senderPersonaId: message.fromSelf ? SELF_ID : conversation.counterpartId,
    fromSelf: message.fromSelf,
    body: message.body,
    scenarioTime: message.scenarioTime,
  }
}

function toSummary(conversation: MockConversation): DmConversation {
  const persona = personaById(conversation.counterpartId)
  const last = conversation.messages.at(-1)
  return {
    id: conversation.id,
    counterpart: {
      personaId: conversation.counterpartId,
      handle: persona?.handle ?? conversation.counterpartId.replace(/^persona-/, ''),
      displayName: persona?.displayName ?? conversation.counterpartId,
      verified: persona?.verified ?? false,
      avatarUrl: persona?.avatarUrl ?? null,
    },
    lastMessage: last === undefined
      ? null
      : { preview: last.body, scenarioTime: last.scenarioTime, fromSelf: last.fromSelf },
    unreadCount: conversation.messages
      .filter(m => !m.fromSelf && m.sequence > conversation.lastRead).length,
  }
}

function parseBody(data: unknown): Record<string, unknown> {
  const parsed: unknown = typeof data === 'string' ? JSON.parse(data) : data
  return typeof parsed === 'object' && parsed !== null ? parsed as Record<string, unknown> : {}
}

export const dmMockAdapter: AxiosAdapter = config => {
  const reply = (status: number, data: unknown): Promise<AxiosResponse> => {
    const response = { data, status, statusText: String(status), headers: {}, config }
    if (status < 400) return Promise.resolve(response)
    return Promise.reject(
      new AxiosError(`Mock ${status}`, 'ERR_BAD_REQUEST', config, undefined, response),
    )
  }

  if (!state.enabled) return reply(404, null)
  if (!state.eligible) return reply(403, null)

  const url = config.url ?? ''
  const method = (config.method ?? 'get').toLowerCase()

  if (method === 'get' && url === '/dms/conversations') {
    const newestFirst = conversations()
      .filter(c => c.messages.length > 0)
      .sort((a, b) => b.activity - a.activity)
    return reply(200, newestFirst.map(toSummary))
  }

  if (method === 'post' && url === '/dms/messages') {
    if (state.failingSends > 0) {
      state.failingSends -= 1
      return reply(500, null)
    }
    const request = parseBody(config.data)
    const recipient = String(request.recipientPersonaId ?? '')
    const clientMessageId = String(request.clientMessageId ?? '')
    const body = sanitizeText(String(request.body ?? ''))
    if (recipient === '' || body.trim() === '' || [...body].length > DM_BODY_MAX) {
      return reply(400, null)
    }
    const conversation = conversationWith(recipient)
    const existing = conversation.messages.find(m => m.clientMessageId === clientMessageId)
    return reply(200, toWire(
      conversation,
      existing ?? append(conversation, body, true, clientMessageId),
    ))
  }

  const match = url.match(/^\/dms\/conversations\/([^/]+)\/(messages|read)$/)
  const conversation = match === null
    ? undefined
    : conversations().find(c => c.id === decodeURIComponent(match[1] ?? ''))
  if (match === null || conversation === undefined) return reply(404, null)

  if (match[2] === 'read') {
    const upTo = Number(parseBody(config.data).upToSequence ?? 0)
    conversation.lastRead = Math.max(conversation.lastRead, upTo)
    return reply(204, null)
  }
  const params = (config.params ?? {}) as { before?: number, limit?: number }
  const before = params.before ?? Number.POSITIVE_INFINITY
  const page = conversation.messages
    .filter(m => m.sequence < before)
    .slice(-(params.limit ?? 50))
  return reply(200, page.map(m => toWire(conversation, m)))
}
