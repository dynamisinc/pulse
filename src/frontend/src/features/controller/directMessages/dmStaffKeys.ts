/**
 * features/controller/directMessages/dmStaffKeys.ts
 * ---------------------------------------------------------------------------
 * The staff DM query keys and retry rule. Imports nothing from the feature, because the launcher
 * probe (in the entry chunk) uses it.
 */

import { isAxiosError } from 'axios'
import type { StaffDmFilters } from './types'

export const staffDmKeys = {
  all: (exerciseId: string) => ['staffDms', exerciseId] as const,
  availability: (exerciseId: string) => ['staffDms', exerciseId, 'availability'] as const,
  list: (exerciseId: string, filters: StaffDmFilters) =>
    ['staffDms', exerciseId, 'list', filters.needsReply, filters.personaId] as const,
  thread: (exerciseId: string, conversationId: string) =>
    ['staffDms', exerciseId, 'thread', conversationId] as const,
}

/** 4xx answers will not change by asking again at once. */
export function retryServerFaultOnce(count: number, error: unknown): boolean {
  const status = isAxiosError(error) ? error.response?.status : undefined
  if (status !== undefined && status < 500) return false
  return count < 1
}
