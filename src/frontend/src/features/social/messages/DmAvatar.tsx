/**
 * features/social/messages/DmAvatar.tsx
 * The counterpart's avatar: the cast persona when the channel knows it, else a
 * neutral silhouette built from the DM wire fields.
 */

import { Avatar } from '../components/Avatar'
import { useSocialDirectory } from '../layout/socialDirectory'
import type { DmCounterpart } from './types'

export function DmAvatar({ counterpart, size }: { counterpart: DmCounterpart, size: number }) {
  const { findById } = useSocialDirectory()
  const persona = findById(counterpart.personaId) ?? {
    kind: 'human' as const,
    avatarColor: '#5b6b75',
    initials: '',
    displayName: counterpart.displayName,
    avatarUrl: counterpart.avatarUrl ?? undefined,
  }
  return <Avatar persona={persona} size={size} />
}
