/**
 * features/social/messages/MessagesPage.tsx
 * ---------------------------------------------------------------------------
 * `/messages` (direct-messages story 04; SOC-060/061, D1 §7). Participant world.
 *
 * LAYOUT: two panes (340px list beside the conversation); on a phone the list,
 * then the conversation with Back. The open conversation is the URL
 * (`?with=<personaId>`), so Back and the profile's Message button both work.
 *
 * ABSENT, NOT DISABLED (D1-011): a session without DMs (observer, read-only,
 * preview, kiosk, persona-less, not eligible, or DMs switched off) is sent Home.
 *
 * The story 06 disclosure is on screen in every view. Incoming messages are
 * announced in one batched polite region (`useIncomingAnnouncements`).
 */

import { useEffect, useRef } from 'react'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faArrowLeft } from '@fortawesome/free-solid-svg-icons'
import { useCanWrite } from '@/features/participant-shell/writeGate'
import { ParticipantTooltip } from '../components/ParticipantTooltip'
import { VerifiedMark } from '../components/VerifiedMark'
import { SocialRedirect } from '../layout/routes/SocialRedirect'
import { useSocialDirectory } from '../layout/socialDirectory'
import {
  HOME_PATH, MESSAGES_PATH, useSocialNavigation,
} from '../layout/socialNavigation'
import { usePhoneLayout } from '../layout/usePhoneLayout'
import { ConversationList } from './ConversationList'
import { DmAvatar } from './DmAvatar'
import { DmDisclosure } from './DmDisclosure'
import { useDmContext } from './dmAvailability'
import { useThreadMessages, type DmScope } from './dmQueries'
import { ThreadPane } from './ThreadPane'
import { useIncomingAnnouncements } from './useIncomingAnnouncements'
import { useTopOffset } from './useTopOffset'
import type { DmConversation, DmCounterpart } from './types'
import styles from './messages.module.css'

export function MessagesPage() {
  const { status, scope, conversations } = useDmContext()
  const errorPageRef = useTopOffset()

  if (status === 'unavailable') return <SocialRedirect to={HOME_PATH} />
  if (status === 'resolving') {
    return <div aria-busy="true" aria-label="Loading messages" data-testid="dm-resolving" />
  }
  if (status === 'error' || scope === undefined) {
    return (
      <section ref={errorPageRef} className={styles.page} data-testid="messages-error">
        <header className={styles.header}><h1 className={styles.title}>Messages</h1></header>
        <DmDisclosure />
        <p className={styles.state} role="status">Messages aren’t available right now.</p>
      </section>
    )
  }
  return <MessagesBody scope={scope} conversations={conversations} />
}

interface MessagesBodyProps {
  readonly scope: DmScope
  readonly conversations: readonly DmConversation[]
}

function MessagesBody({ scope, conversations }: MessagesBodyProps) {
  const { location, back } = useSocialNavigation()
  const phone = usePhoneLayout()
  const canWrite = useCanWrite()
  const directory = useSocialDirectory()
  const pageRef = useTopOffset()

  const requested = new URLSearchParams(location.search).get('with') ?? undefined
  const withId = requested === scope.personaId ? undefined : requested
  const conversation = conversations.find(c => c.counterpart.personaId === withId)
  const persona = withId === undefined ? undefined : directory.findById(withId)
  const counterpart: DmCounterpart | undefined = conversation?.counterpart ??
    (persona === undefined ? undefined : {
      personaId: persona.id,
      handle: persona.handle,
      displayName: persona.displayName,
      verified: persona.verified,
      avatarUrl: persona.avatarUrl,
    })

  const thread = useThreadMessages(scope, conversation?.id)
  const announcement = useIncomingAnnouncements(conversations, {
    counterpartId: withId,
    name: counterpart?.displayName ?? '',
    messages: thread.fresh ? thread.data : undefined,
  })

  // Phone: the list and the conversation replace each other, so move focus with them
  // (a route change only covers arriving on /messages).
  const headingRef = useRef<HTMLHeadingElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const previous = useRef(withId)
  useEffect(() => {
    const was = previous.current
    previous.current = withId
    if (!phone || was === withId) return
    if (withId !== undefined) {
      headingRef.current?.focus()
      return
    }
    const rows = listRef.current?.querySelectorAll<HTMLElement>('[data-counterpart]') ?? []
    for (const row of rows) {
      if (row.dataset.counterpart === was) row.focus()
    }
  }, [withId, phone])

  const showThread = withId !== undefined
  const Heading = phone ? 'h1' : 'h2'
  const threadHeader = counterpart === undefined ? null : (
    <header className={styles.threadHeader}>
      {phone && (
        <ParticipantTooltip label="Back">
          <button
            type="button"
            className={styles.back}
            aria-label="Back"
            onClick={() => back(MESSAGES_PATH)}
          >
            <FontAwesomeIcon icon={faArrowLeft} aria-hidden="true" />
          </button>
        </ParticipantTooltip>
      )}
      <DmAvatar counterpart={counterpart} size={32} />
      <div className={styles.threadWho}>
        <span className={styles.threadNameRow}>
          <Heading ref={headingRef} tabIndex={-1} className={styles.threadName}>
            {counterpart.displayName}
          </Heading>
          {counterpart.verified && <VerifiedMark size={16} />}
        </span>
        <span className={styles.rowHandle}>{`@${counterpart.handle}`}</span>
      </div>
    </header>
  )

  let pane
  if (counterpart !== undefined) {
    pane = (
      <ThreadPane
        key={counterpart.personaId}
        scope={scope}
        counterpart={counterpart}
        conversationId={conversation?.id}
        messages={thread.data}
        failed={thread.failed}
        canWrite={canWrite}
        header={threadHeader}
      />
    )
  } else if (showThread) {
    pane = (
      <div className={styles.thread}>
        {phone && (
          <header className={styles.threadHeader}>
            <button type="button" className={styles.textButton} onClick={() => back(MESSAGES_PATH)}>
              Back
            </button>
            <h1 className={styles.title}>Messages</h1>
          </header>
        )}
        <p className={styles.state} role="status">
          {directory.loading ? 'Loading messages…' : 'This account isn’t available.'}
        </p>
      </div>
    )
  } else {
    pane = (
      <div className={styles.thread}>
        <p className={styles.state}>Select a conversation.</p>
      </div>
    )
  }

  return (
    <section
      ref={pageRef}
      className={styles.page}
      data-testid="messages-page"
      data-layout={phone ? 'phone' : 'two-pane'}
    >
      {!(phone && showThread) && (
        <header className={styles.header}>
          <h1 className={styles.title}>Messages</h1>
        </header>
      )}
      <DmDisclosure />
      <div className={styles.panes}>
        {!(phone && showThread) && (
          <div ref={listRef} className={styles.listPane} data-testid="dm-list-pane">
            <ConversationList conversations={conversations} selectedId={withId} />
          </div>
        )}
        {(!phone || showThread) && pane}
      </div>
      <div className={styles.srOnly} aria-live="polite" aria-atomic="true" data-testid="dm-live">
        {/* A new node per batch, so the same words twice are still announced. */}
        <span key={announcement.batch}>{announcement.text}</span>
      </div>
    </section>
  )
}
