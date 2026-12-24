/**
 * features/portal/hooks/usePortal.ts
 * ---------------------------------------------------------------------------
 * The portal page's one read (exercise-portal story 17, #781): `GET /api/portal`
 * (PC-3 `PortalDto`) through the shared axios client.
 *
 *  - Guarded by 02's `isPortalDto`: an out-of-shape body is an ERROR (fail
 *    closed), never a half-rendered page.
 *  - No exercise id in the URL or a parameter (XC-001): the server scopes by
 *    session. The id keys the cache ONLY, so one exercise's page can never be
 *    served under another.
 *  - `refetchOnMount: 'always'`: coming back to the portal picks up a changed
 *    module list or masthead. There is no push for the portal config itself;
 *    the modules keep their own content live (PRT-006).
 *
 * World: participant. Data only.
 */

import { useQuery } from '@tanstack/react-query'
import { api } from '@/core/services/api'
import { useExerciseContext } from '@/core/exerciseContext'
import { isPortalDto, type PortalDto } from '../contract'
import { withPortalMock } from '../mocks/portalMock'

export const portalQueryKey = (exerciseId: string) => ['portal', exerciseId, 'page'] as const

export async function fetchPortal(signal?: AbortSignal): Promise<PortalDto> {
  const response = await api.get<unknown>('/portal', withPortalMock({ signal }))
  if (!isPortalDto(response.data)) {
    throw new Error('fetchPortal: the response is not a PortalDto')
  }
  return response.data
}

export function usePortal() {
  const { exerciseId } = useExerciseContext()
  return useQuery({
    queryKey: portalQueryKey(exerciseId),
    queryFn: ({ signal }) => fetchPortal(signal),
    refetchOnMount: 'always',
  })
}
