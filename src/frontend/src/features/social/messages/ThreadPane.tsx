/**
 * features/social/messages/ThreadPane.tsx
 * ---------------------------------------------------------------------------
 * One conversation: the messages (own ones accent-styled, D1 §7) and the
 * composer. Bodies are React text nodes, so markup stays inert (NFR-004).
 *
 * READING POSITION (NFR-002): the view follows new messages only while it is at
 * the bottom. Scrolled up, nothing moves and a "New messages" button appears.
 * A conversation is marked read only while its newest messages are on screen in
 * a visible tab.
 *
 * REFUSED SENDS (paused writes and the like) get no Retry; as in the post
 * composer the text stays editable, so it goes back into an EMPTY composer, one
 * message at a time. Only that one's bubble is removed by the next send; the
 * others stay on screen until their turn. Each can also be discarded.
 *
 * WRITES: without `canWrite` (the exercise has ended) there is no composer and
 * no Retry (D1-011: absent, not disabled).
 */

import {
  useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
  type FormEvent, type KeyboardEvent, type ReactNode,
} from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faArrowDown, faCircleExclamation } from '@fortawesome/free-solid-svg-icons'
import { useRelativeScenarioTime } from '@/core/clock'
import { useExerciseContext } from '@/core/exerciseContext'
import { useExerciseEndedFlag } from '@/features/participant-shell/writeGate'
import { sanitizeText } from '../services/sanitize'
import { dmKeys, type DmScope } from './dmQueries'
import {
  classifySendFailure, forgetOutbox, mergeThread, retryDm, sendDm, settleOutbox,
  useDmClaimedIds, useDmOutbox, type ThreadRow,
} from './dmOutbox'
import { markConversationRead } from './dmService'
import { DM_BODY_MAX, type DmConversation, type DmCounterpart, type DmMessage } from './types'
import styles from './messages.module.css'

/** Within this many pixels of the end counts as "at the bottom". */
const BOTTOM_SLACK = 48
/** The character count shows once this few remain. */
const COUNT_FROM = 100

function subscribeVisibility(onChange: () => void): () => void {
  document.addEventListener('visibilitychange', onChange)
  return () => document.removeEventListener('visibilitychange', onChange)
}

const isDocumentVisible = () => document.visibilityState !== 'hidden'

interface MessageRowProps {
  readonly row: ThreadRow
  readonly senderName: string
  readonly canWrite: boolean
  readonly onRetry: (clientMessageId: string) => void
  readonly onDiscard: (clientMessageId: string) => void
}

function MessageRow({ row, senderName, canWrite, onRetry, onDiscard }: MessageRowProps) {
  const { timeZone } = useExerciseContext()
  const time = useRelativeScenarioTime(row.scenarioTime, timeZone)
  const ended = useExerciseEndedFlag()
  const failure = row.pending?.status === 'failed'
    ? classifySendFailure(row.pending.error, ended)
    : undefined
  return (
    <li className={row.fromSelf ? `${styles.message} ${styles.own}` : styles.message}>
      <p className={styles.bubble}>
        <span className={styles.srOnly}>{row.fromSelf ? 'You: ' : `${senderName}: `}</span>
        {row.body}
      </p>
      {failure ? (
        <p className={styles.failed}>
          <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" />
          <span role="status">{failure.message}</span>
          {canWrite && (
            <button
              type="button"
              className={styles.retry}
              onClick={() => (failure.canRetry ? onRetry : onDiscard)(row.key)}
            >
              {failure.canRetry ? 'Retry' : 'Discard'}
            </button>
          )}
        </p>
      ) : (
        <p className={styles.meta}>
          {row.pending?.status === 'sending'
            ? 'Sending…'
            : <time dateTime={row.scenarioTime}>{time}</time>}
        </p>
      )}
    </li>
  )
}

export interface ThreadPaneProps {
  readonly scope: DmScope
  readonly counterpart: DmCounterpart
  /** Absent until the first message of a new conversation has been sent. */
  readonly conversationId: string | undefined
  readonly messages: readonly DmMessage[] | undefined
  readonly failed: boolean
  readonly canWrite: boolean
  readonly header: ReactNode
}

export function ThreadPane({
  scope, counterpart, conversationId, messages, failed, canWrite, header,
}: ThreadPaneProps) {
  const client = useQueryClient()
  const outbox = useDmOutbox()
  const mine = useMemo(
    () => outbox.filter(e => e.exerciseId === scope.exerciseId &&
      e.personaId === scope.personaId && e.recipientPersonaId === counterpart.personaId),
    [outbox, scope, counterpart.personaId],
  )
  const claimed = useDmClaimedIds()
  const { rows, covered } = useMemo(
    () => mergeThread(messages ?? [], mine, claimed),
    [messages, mine, claimed],
  )
  useEffect(() => settleOutbox(covered), [covered])

  const scroller = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const pinned = useRef(true)
  const known = useRef(new Set<string>())
  const [atBottom, setAtBottom] = useState(true)
  const [newBelow, setNewBelow] = useState(false)

  const jumpToBottom = () => {
    const el = scroller.current
    if (el !== null) el.scrollTop = el.scrollHeight
    pinned.current = true
    setAtBottom(true)
    setNewBelow(false)
  }

  useLayoutEffect(() => {
    const added = rows.filter(row => !known.current.has(row.key))
    known.current = new Set(rows.map(row => row.key))
    if (added.length === 0) return
    if (pinned.current || added.some(row => row.pending?.status === 'sending')) jumpToBottom()
    else if (added.some(row => !row.fromSelf)) setNewBelow(true)
  }, [rows])

  // The keyboard or a taller composer shrinks the history without a scroll event:
  // stay at the bottom if that is where the reader was.
  useEffect(() => {
    const el = scroller.current
    if (el === null || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (pinned.current) el.scrollTop = el.scrollHeight
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const handleScroll = () => {
    const el = scroller.current
    if (el === null) return
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < BOTTOM_SLACK
    pinned.current = bottom
    setAtBottom(bottom)
    if (bottom) setNewBelow(false)
  }

  const visible = useSyncExternalStore(subscribeVisibility, isDocumentVisible)
  const newest = messages?.at(-1)?.sequence ?? 0
  const newestIncoming = messages?.reduce((top, m) => (m.fromSelf ? top : m.sequence), 0) ?? 0
  const marked = useRef(0)
  useEffect(() => {
    if (conversationId === undefined || !atBottom || !visible) return
    if (newestIncoming <= marked.current) return
    marked.current = newestIncoming
    markConversationRead(conversationId, newest)
      .then(() => {
        const key = dmKeys.conversations(scope)
        client.setQueryData<DmConversation[]>(key, list =>
          list?.map(c => (c.id === conversationId ? { ...c, unreadCount: 0 } : c)))
        return client.invalidateQueries({ queryKey: key })
      })
      // Tried again when the next message arrives or the thread is reopened.
      .catch(() => { marked.current = 0 })
  }, [conversationId, atBottom, visible, newest, newestIncoming, scope, client])

  const [draft, setDraft] = useState('')
  const [rejected, setRejected] = useState(false)
  const countId = useId()
  // Hand refused messages back to the composer, never over a draft.
  const ended = useExerciseEndedFlag()
  const refused = useMemo(
    () => mine.filter(e => e.status === 'failed' &&
      !classifySendFailure(e.error, ended).canRetry),
    [mine, ended],
  )
  /** The refused entry whose text is in the composer now. */
  const restored = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (draft !== '' || restored.current !== undefined) return
    const next = refused[0]
    if (next === undefined) return
    restored.current = next.clientMessageId
    setDraft(next.body)
  }, [refused, draft])
  const submit = (event?: FormEvent) => {
    event?.preventDefault()
    input.current?.focus()
    const body = sanitizeText(draft).trim()
    if (body === '') {
      setRejected(draft.trim() !== '')
      return
    }
    const after = conversationId === undefined ? 0 : messages === undefined ? undefined : newest
    // Sending again replaces the refused message that was in the composer.
    if (restored.current !== undefined) forgetOutbox([restored.current])
    restored.current = undefined
    sendDm(client, scope, counterpart.personaId, body, after)
    setDraft('')
    setRejected(false)
  }
  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
    submit(event)
  }
  const retry = (clientMessageId: string) => {
    // The Retry button goes away, so keep focus somewhere useful.
    input.current?.focus()
    retryDm(client, clientMessageId)
  }
  const discard = (clientMessageId: string) => {
    input.current?.focus()
    if (restored.current === clientMessageId) {
      restored.current = undefined
      // Take its text out of the composer too, unless it has been edited.
      const body = mine.find(e => e.clientMessageId === clientMessageId)?.body
      setDraft(current => (current === body ? '' : current))
    }
    forgetOutbox([clientMessageId])
  }

  const remaining = DM_BODY_MAX - draft.length
  const showCount = remaining <= COUNT_FROM
  // Spoken only when a threshold is crossed: the text is the same between them.
  const countAnnouncement = remaining <= 0
    ? 'No characters left'
    : remaining <= 20
      ? '20 or fewer characters left'
      : showCount ? '100 or fewer characters left' : ''
  const loading = conversationId !== undefined && messages === undefined && !failed

  return (
    <section className={styles.thread} aria-label={`Conversation with ${counterpart.displayName}`}>
      {header}
      <div
        ref={scroller}
        className={styles.scroller}
        onScroll={handleScroll}
        data-testid="dm-scroller"
        // A scrollable region must be reachable from the keyboard.
        tabIndex={0}
        role="group"
        aria-label="Message history"
      >
        {loading && rows.length === 0 && <p className={styles.state}>Loading messages…</p>}
        {failed && messages === undefined && (
          <p className={styles.state} role="status">Messages aren’t available right now.</p>
        )}
        <ol className={styles.messages}>
          {rows.map(row => (
            <MessageRow
              key={row.key}
              row={row}
              senderName={counterpart.displayName}
              canWrite={canWrite}
              onRetry={retry}
              onDiscard={discard}
            />
          ))}
        </ol>
      </div>

      {newBelow && (
        <div className={styles.newBelow}>
          <button
            type="button"
            className={styles.newBelowButton}
            onClick={() => {
              jumpToBottom()
              scroller.current?.focus({ preventScroll: true })
            }}
          >
            <FontAwesomeIcon icon={faArrowDown} aria-hidden="true" />
            New messages
          </button>
        </div>
      )}

      {canWrite && (
        <form className={styles.composer} onSubmit={submit}>
          {rejected && (
            <p className={styles.composerNote} role="status">That message can’t be sent.</p>
          )}
          {showCount && (
            <p id={countId} className={styles.composerNote}>{`${remaining} characters left`}</p>
          )}
          <span className={styles.srOnly} role="status" data-testid="dm-count-status">
            {countAnnouncement}
          </span>
          <textarea
            ref={input}
            className={styles.input}
            aria-label={`Message to ${counterpart.displayName}`}
            aria-describedby={showCount ? countId : undefined}
            placeholder="Write a message"
            rows={1}
            maxLength={DM_BODY_MAX}
            value={draft}
            onChange={event => setDraft(event.target.value)}
            onKeyDown={handleKeyDown}
          />
          <button type="submit" className={styles.send} aria-disabled={draft.trim() === ''}>
            Send
          </button>
        </form>
      )}
    </section>
  )
}
