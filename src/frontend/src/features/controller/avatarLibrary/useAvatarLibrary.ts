/**
 * features/controller/avatarLibrary/useAvatarLibrary.ts
 * ---------------------------------------------------------------------------
 * React Query read of the bundled avatar library (persona-management story 05, #57). The library
 * is bundled, not exercise data, so the key carries no exercise id; it is stable for the session
 * (a drop-in file appears after the next deploy), so it is cached for the session.
 */

import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import { listAvatarLibrary } from './avatarLibraryService'
import type { AvatarLibraryItem } from './types'

export const AVATAR_LIBRARY_QUERY_KEY = ['staff', 'avatar-library'] as const

export function useAvatarLibrary(): UseQueryResult<AvatarLibraryItem[]> {
  return useQuery({
    queryKey: AVATAR_LIBRARY_QUERY_KEY,
    queryFn: listAvatarLibrary,
    staleTime: 5 * 60_000,
  })
}
