/**
 * features/exerciseLifecycleAdmin/hooks/useExerciseAddressSettings.ts
 * ---------------------------------------------------------------------------
 * The domain new exercises get a name under (#679), for the create form to show. It is help
 * text, so a failed read is not an error state: the form falls back to its plain wording and
 * the server still decides the address.
 *
 * World: STAFF. Pure data hook.
 */
import { useQuery } from '@tanstack/react-query'
import { getExerciseBaseDomain } from '../services/orgExercisesService'

/** The base domain, or `null` when this environment has none, it is not known yet, or the read failed. */
export function useExerciseBaseDomain(): string | null {
  const settings = useQuery({
    queryKey: ['org', 'exercise-addresses'],
    queryFn: getExerciseBaseDomain,
    staleTime: Infinity, // a deployment setting
    retry: false,
  })
  return settings.data ?? null
}
