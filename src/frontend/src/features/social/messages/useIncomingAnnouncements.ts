/**
 * features/social/messages/useIncomingAnnouncements.ts
 * ---------------------------------------------------------------------------
 * The text for the Messages page's polite live region (NFR-001). Arrivals are
 * BATCHED: the first is spoken at once, later ones are counted and spoken
 * together after {@link ANNOUNCE_BATCH_MS}, never one announcement each.
 * What was already there when the page or thread loaded is never announced.
 * The open thread is watched message by message; other conversations through the
 * list's unread counts.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { DmConversation, DmMessage } from './types'

export const ANNOUNCE_BATCH_MS = 3000

function describe(pending: ReadonlyMap<string, number>): string {
  let total = 0
  for (const count of pending.values()) total += count
  const [only] = pending.keys()
  const from = pending.size === 1 ? ` from ${only}` : ''
  return total === 1 ? `New message${from}` : `${total} new messages${from}`
}

export function useIncomingAnnouncements(
  conversations: readonly DmConversation[],
  open: {
    readonly counterpartId: string | undefined
    readonly name: string
    readonly messages: readonly DmMessage[] | undefined
  },
): string {
  const [spoken, setSpoken] = useState('')
  const pending = useRef(new Map<string, number>())
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const flush = useCallback(function speak() {
    timer.current = undefined
    if (pending.current.size === 0) {
      setSpoken('')
      return
    }
    setSpoken(describe(pending.current))
    pending.current = new Map()
    timer.current = setTimeout(speak, ANNOUNCE_BATCH_MS)
  }, [])

  const add = useCallback((name: string, count: number) => {
    pending.current.set(name, (pending.current.get(name) ?? 0) + count)
    if (timer.current === undefined) flush()
  }, [flush])

  useEffect(() => () => {
    clearTimeout(timer.current)
    timer.current = undefined
  }, [])

  const unreadSeen = useRef<Map<string, number> | undefined>(undefined)
  useEffect(() => {
    const seen = unreadSeen.current
    unreadSeen.current = new Map(conversations.map(c => [c.id, c.unreadCount]))
    if (seen === undefined) return
    for (const c of conversations) {
      if (c.counterpart.personaId === open.counterpartId) continue
      const more = c.unreadCount - (seen.get(c.id) ?? 0)
      if (more > 0) add(c.counterpart.displayName, more)
    }
  }, [conversations, open.counterpartId, add])

  const threadSeen = useRef<{ id: string, upTo: number } | undefined>(undefined)
  const { counterpartId, name, messages } = open
  useEffect(() => {
    if (counterpartId === undefined || messages === undefined) return
    const seen = threadSeen.current
    const upTo = messages.at(-1)?.sequence ?? 0
    threadSeen.current = { id: counterpartId, upTo }
    if (seen === undefined || seen.id !== counterpartId) return
    const arrived = messages.filter(m => !m.fromSelf && m.sequence > seen.upTo).length
    if (arrived > 0) add(name, arrived)
  }, [counterpartId, name, messages, add])

  return spoken
}
