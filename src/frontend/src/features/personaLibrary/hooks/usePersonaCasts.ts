/**
 * features/personaLibrary/hooks/usePersonaCasts.ts
 * ---------------------------------------------------------------------------
 * Reads the organization's persona casts (persona-management story 02, #54). STAFF world. Same
 * shape as `usePersonaLibrary` (a `useState` / `useEffect` hook with a module-level refetch
 * signal, so a dialog that merely lists casts mounts in any tree):
 *
 *   const { casts, loading, error } = usePersonaCasts()
 *
 * `invalidateCasts()` makes every mounted hook re-read; the Casts section calls it after each
 * write. A refetch keeps the previous list on screen; a first read that fails leaves the list
 * empty and reports `error` (the caller says so; it never reads as "no casts").
 */

import { useEffect, useState, useSyncExternalStore } from 'react'
import { listCasts } from '../services/castService'
import type { CastSummary } from '../types/cast'

let version = 0
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Makes every mounted `usePersonaCasts` re-read. Safe with nothing mounted. */
export function invalidateCasts(): void {
  version += 1
  for (const listener of [...listeners]) listener()
}

export interface UsePersonaCastsResult {
  readonly casts: readonly CastSummary[]
  /** True until the first read settled. */
  readonly loading: boolean
  readonly error: unknown
}

const NONE: readonly CastSummary[] = []

export function usePersonaCasts(): UsePersonaCastsResult {
  const signal = useSyncExternalStore(subscribe, () => version)
  const [state, setState] = useState<{
    readonly casts: readonly CastSummary[] | null
    readonly error: unknown
    readonly settled: boolean
  }>({ casts: null, error: undefined, settled: false })

  useEffect(() => {
    let cancelled = false
    listCasts()
      .then(casts => {
        if (!cancelled) setState({ casts, error: undefined, settled: true })
      })
      .catch((error: unknown) => {
        if (cancelled) return
        setState(previous => ({ casts: previous.casts, error, settled: true }))
      })
    return () => {
      cancelled = true
    }
  }, [signal])

  return { casts: state.casts ?? NONE, loading: !state.settled, error: state.error }
}
