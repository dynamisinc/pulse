/**
 * features/social/messages/dmOutbox.ts
 * ---------------------------------------------------------------------------
 * Messages this tab has sent that the thread read has not caught up with:
 * optimistic ("sending"), failed (with Retry) and accepted ("sent"). A module
 * store, so a failed message is still there after the participant looks at
 * another conversation or page. Cleared on sign-out.
 *
 * NO DUPLICATES: a retry reuses the same `clientMessageId`, which the server
 * stores once. If a send's outcome is unknown (no answer, 5xx) and the thread
 * read then shows the message anyway, {@link mergeThread} drops the local copy.
 */

import { useSyncExternalStore } from 'react'
import { isAxiosError } from 'axios'
import type { QueryClient } from '@tanstack/react-query'
import { registerSessionReset } from '@/core/auth/sessionReset'
import { scenarioNow } from '@/core/clock'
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
  readonly rateLimited?: boolean
  readonly message?: DmMessage
}

let entries: readonly OutboxEntry[] = []
const listeners = new Set<() => void>()

function publish(next: readonly OutboxEntry[]): void {
  entries = next
  for (const listener of [...listeners]) listener()
}

function patch(clientMessageId: string, change: Partial<OutboxEntry>): void {
  publish(entries.map(e => (e.clientMessageId === clientMessageId ? { ...e, ...change } : e)))
}

export function resetDmOutbox(): void {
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

/** Drops entries the thread read now covers. */
export function forgetOutbox(clientMessageIds: readonly string[]): void {
  if (clientMessageIds.length === 0) return
  publish(entries.filter(e => !clientMessageIds.includes(e.clientMessageId)))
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
      rateLimited: status === 429,
      unknownOutcome: status === undefined || status >= 500,
    })
  }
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
  patch(clientMessageId, { status: 'sending', rateLimited: false })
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

export interface MergedThread {
  readonly rows: readonly ThreadRow[]
  /** Outbox entries the server messages now cover; safe to forget. */
  readonly covered: readonly string[]
}

/** Server messages (by sequence) followed by this conversation's unconfirmed sends. */
export function mergeThread(
  server: readonly DmMessage[],
  outbox: readonly OutboxEntry[],
): MergedThread {
  const serverIds = new Set(server.map(m => m.id))
  const claimed = new Set(outbox.flatMap(e => (e.message ? [e.message.id] : [])))
  const covered: string[] = []
  const accepted: DmMessage[] = []
  const unconfirmed: OutboxEntry[] = []

  for (const entry of outbox) {
    if (entry.message !== undefined) {
      if (serverIds.has(entry.message.id)) covered.push(entry.clientMessageId)
      else accepted.push(entry.message)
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
    if (entry.status === 'failed') covered.push(entry.clientMessageId)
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
