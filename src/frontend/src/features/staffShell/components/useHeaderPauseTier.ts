/**
 * The pause tier for the header's state pill on staff pages that do not own the pause control
 * (#1103). Without it only the controller console said ENGINE PAUSED or WORLD FROZEN, while
 * Channel content, Participants, the Evaluator dashboard and the rest kept saying LIVE.
 *
 * World: STAFF, exercise scope only. `GET /api/steering/pause-tier` is open to any staff role
 * assigned to the exercise. It carries no push, so the header re-reads it on an interval and when
 * the window is focused. A failed read shows the lifecycle state, never a guessed tier.
 */

import { useQuery } from '@tanstack/react-query'
import { USE_MOCK_DATA } from '@/core/config/mockData'
import { useResolvedScope, type ExerciseStatus } from '@/core/exerciseContext'
import {
  fetchPauseTier,
  type PauseTierServerState,
} from '@/features/controller/services/livePauseTierActions'
import type { PauseTier } from '@/features/controller/hooks/usePauseState'

/** How often a staff header re-reads the pause tier. */
export const HEADER_PAUSE_REFRESH_MS = 15_000

export const HEADER_PAUSE_QUERY_KEY = ['staff', 'pause-tier'] as const

/**
 * The lifecycle states where a pause tier means something on the pill. A tier recorded before
 * EndEx is still recorded after it and must not hide ENDEX.
 */
export const WORLD_RUNNING_STATUSES: readonly ExerciseStatus[] = ['live', 'paused', 'active']

/** The words the pill uses, the same ones as the console's pause pill. */
const HEADER_LABELS: Readonly<Record<Exclude<PauseTier, 'running'>, string>> = {
  injects: 'INJECTS PAUSED',
  engine: 'ENGINE PAUSED',
  freeze: 'WORLD FROZEN',
}

/** Never shows a freeze that the server says did not reach the clock. */
const selectLabel = ({ tier, clockFrozen }: PauseTierServerState): string | null =>
  tier === 'running' || (tier === 'freeze' && !clockFrozen) ? null : HEADER_LABELS[tier]

/** The active pause tier's label, or `null`. `enabled` is false where the page supplies its own. */
export function useHeaderPauseLabel(enabled: boolean): string | null {
  const resolved = useResolvedScope()
  const active = enabled
    && !USE_MOCK_DATA
    && resolved.kind === 'exercise'
    && WORLD_RUNNING_STATUSES.includes(resolved.scope.status)
  const { data, isError } = useQuery({
    queryKey: HEADER_PAUSE_QUERY_KEY,
    queryFn: fetchPauseTier,
    select: selectLabel,
    enabled: active,
    refetchInterval: HEADER_PAUSE_REFRESH_MS,
    // The shared client turns this off; a header left in the background must not keep a stale tier.
    refetchOnWindowFocus: 'always',
  })
  return active && !isError ? data ?? null : null
}
