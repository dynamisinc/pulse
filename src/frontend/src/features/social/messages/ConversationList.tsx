/**
 * features/social/messages/ConversationList.tsx
 * ---------------------------------------------------------------------------
 * The conversation list (D1 §7). Rows are real links to `/messages?with=…`.
 * Unread is a number with the word "unread" for assistive tech, plus weight:
 * never colour alone (NFR-001). Previews are plain text (NFR-004); times are
 * scenario time (COR-053).
 */

import { useRelativeScenarioTime } from '@/core/clock'
import { useExerciseContext } from '@/core/exerciseContext'
import { VerifiedMark } from '../components/VerifiedMark'
import { formatUnreadBadge } from '../notifications/unreadBadge'
import { socialPaths, useSocialLinkClick } from '../layout/socialNavigation'
import { DmAvatar } from './DmAvatar'
import type { DmConversation } from './types'
import styles from './messages.module.css'

function RowTime({ instant }: { instant: string }) {
  const { timeZone } = useExerciseContext()
  const label = useRelativeScenarioTime(instant, timeZone)
  return <time className={styles.rowTime} dateTime={instant}>{label}</time>
}

interface ConversationListProps {
  readonly conversations: readonly DmConversation[]
  readonly selectedId: string | undefined
}

export function ConversationList({ conversations, selectedId }: ConversationListProps) {
  const onLink = useSocialLinkClick()

  if (conversations.length === 0) {
    return (
      <p className={styles.state}>
        No messages yet. To start one, open someone’s profile and select Message.
      </p>
    )
  }

  return (
    <ul className={styles.list} aria-label="Conversations">
      {conversations.map(({ id, counterpart, lastMessage, unreadCount }) => {
        const path = socialPaths.messages(counterpart.personaId)
        const selected = counterpart.personaId === selectedId
        return (
          <li key={id}>
            <a
              className={selected ? `${styles.row} ${styles.rowSelected}` : styles.row}
              href={path}
              aria-current={selected ? 'true' : undefined}
              data-counterpart={counterpart.personaId}
              data-unread={unreadCount > 0 ? 'true' : undefined}
              onClick={event => onLink(event, path)}
            >
              <DmAvatar counterpart={counterpart} size={40} />
              <span className={styles.rowText}>
                <span className={styles.rowTop}>
                  <span className={styles.rowName}>{counterpart.displayName}</span>
                  {counterpart.verified && <VerifiedMark size={15} />}
                  <span className={styles.rowHandle}>{`@${counterpart.handle}`}</span>
                </span>
                <span className={styles.rowBottom}>
                  <span className={styles.preview}>
                    {lastMessage?.fromSelf ? 'You: ' : ''}{lastMessage?.preview}
                  </span>
                  {lastMessage && <RowTime instant={lastMessage.scenarioTime} />}
                  {unreadCount > 0 && (
                    <span className={styles.badge} data-testid="dm-unread">
                      {formatUnreadBadge(unreadCount)}
                      <span className={styles.srOnly}> unread</span>
                    </span>
                  )}
                </span>
              </span>
            </a>
          </li>
        )
      })}
    </ul>
  )
}
