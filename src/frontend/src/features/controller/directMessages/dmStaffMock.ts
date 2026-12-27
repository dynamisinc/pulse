/**
 * features/controller/directMessages/dmStaffMock.ts
 * ---------------------------------------------------------------------------
 * The dev/test stand-in for the staff DM routes (only reached when `USE_MOCK_DATA`), over the
 * seeded Fairhaven cast. It mirrors the server rules the page depends on: needs-reply derivation,
 * newest-first paging with an opaque cursor, sequence paging, sanitizing, the 1,000 code point
 * limit, held-sender 409, `clientMessageId` replay and 404 when switched off.
 *
 * Held by a participant: @dreyes_fh and @mvega_fh.
 *
 * FORCING A REFUSAL IN THE BROWSER - put one of these words in the message:
 *   #held     409 participant-held-persona
 *   #removed  409 message-removed
 *   #bad      400 (sender not in this exercise)
 *   #limit    429 rate limit
 *   #flaky    the first send stores the message but answers 500; Send again replays it
 */

import { AxiosError, type AxiosAdapter, type AxiosResponse } from 'axios'
import { registerSessionReset } from '@/core/auth/sessionReset'
import { scenarioNow } from '@/core/clock'
import { personaById } from '@/features/personas'
import { sanitizeText } from '@/features/social/services/sanitize'
import { STAFF_DM_BODY_MAX, type StaffDmConversation, type StaffDmMessage } from './types'

const HELD: ReadonlySet<string> = new Set(['persona-dreyes_fh', 'persona-mvega_fh'])

interface MockMessage extends StaffDmMessage {
  readonly clientMessageId?: string
}

interface MockConversation {
  readonly id: string
  readonly personaIds: readonly [string, string]
  readonly messages: MockMessage[]
  /** Higher = more recently written to (the server's wall-clock order). */
  activity: number
}

interface MockState {
  conversations: MockConversation[] | undefined
  enabled: boolean
  activity: number
}

const initialState = (): MockState => ({ conversations: undefined, enabled: true, activity: 0 })
let state = initialState()

export function resetStaffDmMock(): void {
  state = initialState()
}
registerSessionReset(resetStaffDmMock, import.meta.hot)

/** Test control: switch the feature off (every route 404s). */
export function mockStaffDmSetEnabled(enabled: boolean): void {
  state.enabled = enabled
}

// The seeded cast's ids are the lower-cased handle.
const id = (handle: string) => `persona-${handle.toLowerCase()}`

function build(
  list: MockConversation[],
  from: string,
  to: string,
  body: string,
  minutesAgo: number,
  staff: boolean,
  clientMessageId?: string,
): MockMessage {
  const pair: [string, string] = from < to ? [from, to] : [to, from]
  const conversationId = `dm-${pair[0]}-${pair[1]}`
  let conversation = list.find(c => c.id === conversationId)
  if (conversation === undefined) {
    conversation = { id: conversationId, personaIds: pair, messages: [], activity: 0 }
    list.push(conversation)
  }
  const sequence = (conversation.messages.at(-1)?.sequence ?? 0) + 1
  const message: MockMessage = {
    id: `${conversationId}-${sequence}`,
    conversationId,
    sequence,
    senderPersonaId: from,
    body,
    scenarioTime: new Date(scenarioNow().getTime() - minutesAgo * 60_000).toISOString(),
    origin: staff ? 'controller-as-persona' : 'participant',
    // The run-sheet mock's controller, so the roster can name them.
    actingHumanId: staff ? 'human-controller-01' : `human-${from.replace('persona-', '')}`,
    wallClockTime: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
    ...(clientMessageId !== undefined ? { clientMessageId } : {}),
  }
  conversation.messages.push(message)
  state.activity += 1
  conversation.activity = state.activity
  return message
}

/** Seeded oldest first, so later entries list first. */
function seed(): MockConversation[] {
  const list: MockConversation[] = []
  const say = (from: string, to: string, body: string, minutesAgo: number, staff = false) => {
    build(list, id(from), id(to), body, minutesAgo, staff)
  }

  // Quieter scripted threads, so the list has a second page.
  const cast = [
    'FairhavenWater', 'FairhavenWaterUpd', 'FulcoEM', 'Newsline7', 'TheScoopHQ',
    'mvega_fh', 'tbrandt41', 'kwardFH', 'dreyes_fh',
  ]
  const named = new Set([
    'dreyes_fh:FulcoEM', 'mvega_fh:Newsline7', 'dreyes_fh:Newsline7',
    'dreyes_fh:FairhavenWaterUpd', 'FulcoEM:FairhavenWater', 'dreyes_fh:mvega_fh',
    'mvega_fh:FairhavenWater',
  ])
  let age = 400
  cast.forEach((a, i) => cast.slice(i + 1).forEach(b => {
    if (named.has(`${a}:${b}`) || named.has(`${b}:${a}`)) return
    const [from, to] = HELD.has(id(a)) ? [b, a] : [a, b]
    if (HELD.has(id(from))) return
    say(from, to, `Background check-in from @${from}.`, age, true)
    age -= 3
  }))

  say('FulcoEM', 'FairhavenWater', 'Can you confirm the pressure readings before 2 PM?', 70, true)
  say('FairhavenWater', 'FulcoEM', 'Confirmed. Zones 2-4 only.', 66, true)
  say('dreyes_fh', 'mvega_fh', 'Are you still boiling water?', 50)
  say('mvega_fh', 'dreyes_fh', 'Yes, until they say otherwise.', 46)
  say('mvega_fh', 'FairhavenWater', 'Is the east side included?', 40)
  say('FairhavenWater', 'mvega_fh', 'No. The advisory covers Zones 2-4.', 36, true)
  say('dreyes_fh', 'Newsline7', 'I saw trucks at the plant.', 30)
  say('Newsline7', 'dreyes_fh', 'Thanks. Can you send us the time you saw them?', 27, true)
  say('FairhavenWaterUpd', 'dreyes_fh',
    'Your account may be affected. Reply with your address to confirm.', 18, true)
  say('mvega_fh', 'Newsline7', 'My whole street has brown water. Is anyone covering this?', 8)
  say('dreyes_fh', 'FulcoEM', 'Is it safe to shower? My neighbour says no.', 6)
  say('dreyes_fh', 'FulcoEM', 'Also, where is the bottled water pickup?', 3)
  return list
}

function conversations(): MockConversation[] {
  state.conversations ??= seed()
  return state.conversations
}

function needsReply(conversation: MockConversation): boolean {
  const last = conversation.messages.at(-1)
  if (last === undefined) return false
  const other = conversation.personaIds.find(p => p !== last.senderPersonaId)
  return HELD.has(last.senderPersonaId) && other !== undefined && !HELD.has(other)
}

function toPersona(personaId: string) {
  const persona = personaById(personaId)
  return {
    personaId,
    handle: persona?.handle ?? personaId.replace(/^persona-/, ''),
    displayName: persona?.displayName ?? personaId,
    verified: persona?.verified ?? false,
    participantHeld: HELD.has(personaId),
  }
}

function toRow(conversation: MockConversation): StaffDmConversation | undefined {
  const last = conversation.messages.at(-1)
  if (last === undefined) return undefined
  return {
    id: conversation.id,
    personas: [toPersona(conversation.personaIds[0]), toPersona(conversation.personaIds[1])],
    lastMessage: {
      preview: last.body,
      senderPersonaId: last.senderPersonaId,
      origin: last.origin,
      scenarioTime: last.scenarioTime,
      wallClockTime: last.wallClockTime,
    },
    needsReply: needsReply(conversation),
  }
}

function toWire(message: MockMessage): StaffDmMessage {
  const { clientMessageId: _omitted, ...wire } = message
  return wire
}

function parseBody(data: unknown): Record<string, unknown> {
  const parsed: unknown = typeof data === 'string' ? JSON.parse(data) : data
  return typeof parsed === 'object' && parsed !== null ? parsed as Record<string, unknown> : {}
}

const flakySent = new Set<string>()

export const dmStaffMockAdapter: AxiosAdapter = config => {
  const reply = (status: number, data: unknown): Promise<AxiosResponse> => {
    const response = { data, status, statusText: String(status), headers: {}, config }
    if (status < 400) return Promise.resolve(response)
    return Promise.reject(
      new AxiosError(`Mock ${status}`, 'ERR_BAD_REQUEST', config, undefined, response),
    )
  }
  if (!state.enabled) return reply(404, null)

  const url = config.url ?? ''
  const method = (config.method ?? 'get').toLowerCase()
  const params = (config.params ?? {}) as {
    needsReply?: boolean
    personaId?: string
    before?: string | number
    limit?: number
  }

  if (method === 'get' && url === '/staff/dms/conversations') {
    const before = params.before === undefined ? Infinity : Number(params.before)
    const limit = params.limit ?? 50
    const matching = conversations()
      .filter(c => c.activity < before)
      .filter(c => params.needsReply !== true || needsReply(c))
      .filter(c => params.personaId === undefined || c.personaIds.includes(params.personaId))
      .sort((a, b) => b.activity - a.activity)
    const page = matching.slice(0, limit)
    return reply(200, {
      items: page.map(toRow),
      nextBefore: matching.length > limit ? String(page.at(-1)?.activity) : null,
    })
  }

  if (method === 'post' && url === '/staff/dms/messages') {
    const request = parseBody(config.data)
    const sender = String(request.senderPersonaId ?? '')
    const recipient = String(request.recipientPersonaId ?? '')
    const clientMessageId = String(request.clientMessageId ?? '')
    const body = sanitizeText(String(request.body ?? ''))
    if (body.includes('#held')) return reply(409, { reason: 'participant-held-persona' })
    if (body.includes('#removed')) return reply(409, { reason: 'message-removed' })
    if (body.includes('#limit')) return reply(429, null)
    if (body.includes('#bad') || personaById(sender) === undefined) {
      return reply(400, { error: 'The sender persona is not in this exercise.' })
    }
    if (personaById(recipient) === undefined || recipient === sender) {
      return reply(400, { error: 'The recipient persona is not in this exercise.' })
    }
    if (body.trim() === '' || [...body].length > STAFF_DM_BODY_MAX) {
      return reply(400, { error: 'The message must be 1 to 1,000 characters.' })
    }
    const stored = conversations()
      .flatMap(c => c.messages)
      .find(m => m.clientMessageId === clientMessageId && m.senderPersonaId === sender &&
        m.origin === 'controller-as-persona')
    if (stored !== undefined) return reply(200, toWire(stored))
    if (HELD.has(sender)) return reply(409, { reason: 'participant-held-persona' })
    const message = build(conversations(), sender, recipient, body, 0, true, clientMessageId)
    if (body.includes('#flaky') && !flakySent.has(clientMessageId)) {
      flakySent.add(clientMessageId)
      return reply(500, null)
    }
    return reply(200, toWire(message))
  }

  const match = url.match(/^\/staff\/dms\/conversations\/([^/]+)\/messages$/)
  const conversation = match === null
    ? undefined
    : conversations().find(c => c.id === decodeURIComponent(match[1] ?? ''))
  if (conversation === undefined) return reply(404, null)
  const before = params.before === undefined ? Infinity : Number(params.before)
  const page = conversation.messages
    .filter(m => m.sequence < before)
    .slice(-(params.limit ?? 50))
  return reply(200, page.map(toWire))
}
