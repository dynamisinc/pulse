/**
 * features/social/messages/dmAvailability.ts
 * ---------------------------------------------------------------------------
 * Whether this viewer has direct messages at all, and how many are unread
 * (story 04). The availability probe IS the conversation list:
 *   404 -> DMs are switched off on the server; 403 -> this session is not
 *   eligible. Either way nothing DM-related renders (D1-011: absent, not
 *   disabled). Observer, read-only, preview, kiosk and persona-less sessions
 *   never ask.
 *
 * `useDmAvailability()` runs the one list poll and is called once, by
 * `SocialChannel`, which publishes the answer through {@link DmContext} for the
 * page and the profile's Message button. With no provider the answer is
 * "unavailable", so a component mounted on its own shows no DM entry point.
 */

import { createContext, useContext, useMemo } from 'react'
import { useSession } from '@/core/auth'
import {
  affordancesAvailable,
  useShellContext,
} from '@/features/participant-shell/mountContract'
import { isDmRefusal, useConversationList, type DmScope } from './dmQueries'
import type { DmConversation } from './types'

export interface DmAvailability {
  /** `resolving`: not known yet. `error`: the first read failed for another reason. */
  readonly status: 'resolving' | 'available' | 'unavailable' | 'error'
  readonly conversations: readonly DmConversation[]
  readonly unread: number
  readonly scope: DmScope | undefined
}

const NONE: readonly DmConversation[] = []

const ABSENT: DmAvailability = {
  status: 'unavailable', conversations: NONE, unread: 0, scope: undefined,
}

export const DmContext = createContext<DmAvailability>(ABSENT)

export function useDmContext(): DmAvailability {
  return useContext(DmContext)
}

export function useDmAvailability(): DmAvailability {
  const { variant, variantPending } = useShellContext()
  const session = useSession()
  const { exerciseId, personaId, isReadOnly } = session
  const eligible = variantPending !== true && affordancesAvailable(variant) && !isReadOnly
  const scope = useMemo<DmScope | undefined>(
    () => (eligible && exerciseId !== null && personaId !== undefined
      ? { exerciseId, personaId }
      : undefined),
    [eligible, exerciseId, personaId],
  )
  const { data, error } = useConversationList(scope)

  return useMemo<DmAvailability>(() => {
    if (variantPending === true) return { ...ABSENT, status: 'resolving' }
    if (scope === undefined || isDmRefusal(error)) return ABSENT
    if (data === undefined) {
      return { ...ABSENT, scope, status: error === null ? 'resolving' : 'error' }
    }
    const unread = data.reduce((sum, c) => sum + c.unreadCount, 0)
    return { status: 'available', conversations: data, unread, scope }
  }, [variantPending, scope, data, error])
}
