/**
 * features/social/messages/dmOutbox.ts
 * ---------------------------------------------------------------------------
 * Messages this tab has sent that the thread read has not caught up with:
 * optimistic ("sending"), failed (with Retry) and accepted ("sent"). A module
 * store, so a failed message is still there after the participant looks at
 * another conversation or page. Cleared on sign-out.
 *
 * REFUSALS follow the post composer ({@link classifySendFailure}): a 4xx other
 * than 408/429 (paused writes are 409) offers no Retry, and a 403 once the
 * exercise has ended says so.
 *
 * NO DUPLICATES: a retry reuses the same `clientMessageId`, which the server
 * stores once. If a send's outcome is unknown (no answer, 5xx) and the thread
 * read then shows the message anyway, {@link mergeThread} drops the local copy.
 * A stored message accounts for ONE send only, so the ids already accounted for
 * are remembered after their entries are forgotten: otherwise a second, failed
 * send of the same text would be matched to the first one's message and vanish.
 */

import { useSyncExternalStore } from 'react'
import { isAxiosError } from 'axios'
import type { QueryClient } from '@tanstack/react-query'
import { registerSessionReset } from '@/core/auth/sessionReset'
import { scenarioNow } from '@/core/clock'
import {
  EXERCISE_ENDED_WRITE_MESSAGE, isEndedRefusal,
} from '@/features/participant-shell/writeGate'
import { dmKeys, type DmScope } from './dmQueries'
import { sendMessage } from './dmService'
import type { DmMessage } from './types'

export interface OutboxEntry {
  readonly clientMessageId: string
  readonly exerciseId: string
  readonly personaId: string
  readonly recipientPersonaId: string
  readonly body: string
  readonly scenarioTime: string
  /** Newest sequence in the thread when sending; `undefined` if not yet loaded. */
  readonly afterSequence: number | undefined
  readonly status: 'sending' | 'failed' | 'sent'
  /** The server may have stored it even though no good answer arrived. */
  readonly unknownOutcome?: boolean
  /** Why the last attempt failed; classified when shown, as "ended" can be learned late. */
  readonly error?: unknown
  readonly message?: DmMessage
}

let entries: readonly OutboxEntry[] = []
/** Server message ids that have already accounted for a send. */
let claimedIds: ReadonlySet<string> = new Set()
const listeners = new Set<() => void>()

function publish(next: readonly OutboxEntry[]): void {
  entries = next
  for (const listener of [...listeners]) listener()
}

function patch(clientMessageId: string, change: Partial<OutboxEntry>): void {
  publish(entries.map(e => (e.clientMessageId === clientMessageId ? { ...e, ...change } : e)))
}

export function resetDmOutbox(): void {
  claimedIds = new Set()
  publish([])
}
registerSessionReset(resetDmOutbox, import.meta.hot)

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useDmOutbox(): readonly OutboxEntry[] {
  return useSyncExternalStore(subscribe, () => entries)
}

export function useDmClaimedIds(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, () => claimedIds)
}

/** Drops entries, without recording anything against the thread. */
export function forgetOutbox(clientMessageIds: readonly string[]): void {
  if (clientMessageIds.length === 0) return
  publish(entries.filter(e => !clientMessageIds.includes(e.clientMessageId)))
}

/** Drops entries the thread read now covers, remembering which message covered each. */
export function settleOutbox(covered: readonly CoveredSend[]): void {
  if (covered.length === 0) return
  claimedIds = new Set([...claimedIds, ...covered.map(c => c.messageId)])
  forgetOutbox(covered.map(c => c.clientMessageId))
}

function newClientMessageId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID()
  // Non-secure context (a dev server over plain HTTP on a LAN): a v4-shaped id.
  return 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'
    .replace(/x/g, () => Math.floor(Math.random() * 16).toString(16))
}

async function deliver(client: QueryClient, entry: OutboxEntry): Promise<void> {
  try {
    const message = await sendMessage({
      recipientPersonaId: entry.recipientPersonaId,
      body: entry.body,
      clientMessageId: entry.clientMessageId,
    })
    patch(entry.clientMessageId, { status: 'sent', message })
    const scope: DmScope = entry
    void client.invalidateQueries({ queryKey: dmKeys.all(scope) })
  } catch (error) {
    const status = isAxiosError(error) ? error.response?.status : undefined
    patch(entry.clientMessageId, {
      status: 'failed',
      error,
      unknownOutcome: status === undefined || status >= 500,
    })
  }
}

export interface SendFailure {
  readonly message: string
  /** False when the server refused it: sending the same thing again would be refused too. */
  readonly canRetry: boolean
}

export function classifySendFailure(error: unknown, ended: boolean): SendFailure {
  if (isEndedRefusal(error, ended)) {
    return { message: EXERCISE_ENDED_WRITE_MESSAGE, canRetry: false }
  }
  const status = isAxiosError(error) ? error.response?.status : undefined
  if (status === 429) return { message: 'Not sent. Wait a moment, then retry.', canRetry: true }
  if (status !== undefined && status !== 408 && status >= 400 && status < 500) {
    return {
      message: 'Your message wasn’t accepted right now. ' +
        'Change it if you like, then try sending again.',
      canRetry: false,
    }
  }
  return { message: 'Not sent.', canRetry: true }
}

export function sendDm(
  client: QueryClient,
  scope: DmScope,
  recipientPersonaId: string,
  body: string,
  afterSequence: number | undefined,
): void {
  const entry: OutboxEntry = {
    clientMessageId: newClientMessageId(),
    exerciseId: scope.exerciseId,
    personaId: scope.personaId,
    recipientPersonaId,
    body,
    scenarioTime: scenarioNow().toISOString(),
    afterSequence,
    status: 'sending',
  }
  publish([...entries, entry])
  void deliver(client, entry)
}

export function retryDm(client: QueryClient, clientMessageId: string): void {
  const entry = entries.find(e => e.clientMessageId === clientMessageId)
  if (entry === undefined || entry.status !== 'failed') return
  patch(clientMessageId, { status: 'sending', error: undefined })
  void deliver(client, entry)
}

/** One row of the thread: a server message, or a local one not yet read back. */
export interface ThreadRow {
  readonly key: string
  readonly fromSelf: boolean
  readonly body: string
  readonly scenarioTime: string
  readonly sequence?: number
  readonly pending?: OutboxEntry
}

export interface CoveredSend {
  readonly clientMessageId: string
  readonly messageId: string
}

export interface MergedThread {
  readonly rows: readonly ThreadRow[]
  /** Outbox entries the server messages now cover; safe to forget. */
  readonly covered: readonly CoveredSend[]
}

/** Server messages (by sequence) followed by this conversation's unconfirmed sends. */
export function mergeThread(
  server: readonly DmMessage[],
  outbox: readonly OutboxEntry[],
  alreadyClaimed: ReadonlySet<string> = new Set(),
): MergedThread {
  const serverIds = new Set(server.map(m => m.id))
  const claimed = new Set([
    ...alreadyClaimed,
    ...outbox.flatMap(e => (e.message ? [e.message.id] : [])),
  ])
  const covered: CoveredSend[] = []
  const accepted: DmMessage[] = []
  const unconfirmed: OutboxEntry[] = []

  for (const entry of outbox) {
    if (entry.message !== undefined) {
      if (serverIds.has(entry.message.id)) {
        covered.push({ clientMessageId: entry.clientMessageId, messageId: entry.message.id })
      } else accepted.push(entry.message)
      continue
    }
    const { afterSequence } = entry
    const mayBeStored = entry.status === 'sending' || entry.unknownOutcome === true
    const match = !mayBeStored || afterSequence === undefined
      ? undefined
      : server.find(m => m.fromSelf && m.sequence > afterSequence &&
        m.body === entry.body && !claimed.has(m.id))
    if (match === undefined) {
      unconfirmed.push(entry)
      continue
    }
    claimed.add(match.id)
    if (entry.status === 'failed') {
      covered.push({ clientMessageId: entry.clientMessageId, messageId: match.id })
    }
  }

  const stored: ThreadRow[] = [...server, ...accepted]
    .sort((a, b) => a.sequence - b.sequence)
    .map(m => ({
      key: m.id,
      fromSelf: m.fromSelf,
      body: m.body,
      scenarioTime: m.scenarioTime,
      sequence: m.sequence,
    }))
  const pending: ThreadRow[] = unconfirmed.map(e => ({
    key: e.clientMessageId,
    fromSelf: true,
    body: e.body,
    scenarioTime: e.scenarioTime,
    pending: e,
  }))
  return { rows: [...stored, ...pending], covered }
}
