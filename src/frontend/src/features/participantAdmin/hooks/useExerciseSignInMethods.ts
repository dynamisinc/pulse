/**
 * Which sign-in methods the active exercise accepts (#577), for the Participants page. The key
 * includes the exercise id, only to key the cache, like `useRoster`. World: STAFF.
 */

import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import { useExerciseContext } from '@/core/exerciseContext'
import {
  getSignInMethods,
  type SignInMethodsError,
  type SignInMethodsState,
} from '@/features/planner/services/signInMethodsService'

export function useExerciseSignInMethods(): UseQueryResult<SignInMethodsState, SignInMethodsError> {
  const { exerciseId } = useExerciseContext()
  return useQuery<SignInMethodsState, SignInMethodsError>({
    queryKey: ['participantAdmin', exerciseId, 'sign-in-methods'],
    queryFn: getSignInMethods,
    staleTime: 0,
  })
}
