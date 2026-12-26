/**
 * features/social/messages/dmUnread.ts
 * The Messages link's accessible name, kept in step with the visible badge text
 * (same cap as the bell; WCAG 2.5.3 label in name).
 */

import { formatUnreadBadge } from '../notifications/unreadBadge'

export function messagesLinkName(unread: number): string {
  return unread > 0 ? `Messages, ${formatUnreadBadge(unread)} unread` : 'Messages'
}
