/**
 * features/personaLibrary/hooks/usePersonaLibrary.ts
 * ---------------------------------------------------------------------------
 * Reads the org persona-template library for a component (persona-management story 01, #53).
 * STAFF world. A `useState` / `useEffect` hook (like `useStaffPersonas`, deliberately NOT React
 * Query so a dialog that merely lists templates mounts in any tree), with a module-level refetch
 * signal: `invalidateTemplates()` makes every mounted `usePersonaLibrary` re-read. The library
 * page calls it after each write; the persona "Save to library" action calls it too, so an open
 * library page or create dialog sees the new template.
 *
 *   const { templates, loading, error } = usePersonaLibrary({ includeArchived })
 *
 * A refetch keeps the previously loaded list on screen (no loading flash). A first read that
 * fails leaves the list empty and reports `error` (the caller says so; it never reads as "no
 * templates"). Templates are org-scoped, not exercise-scoped, so nothing here is keyed on an
 * exercise; the server resolves the organization from the session.
 */

import { useEffect, useState, useSyncExternalStore } from 'react'
import type { PersonaLibraryTemplate } from '@/features/personas'
import { listTemplates } from '../services/templateService'

let version = 0
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Makes every mounted `usePersonaLibrary` re-read the library. Safe with nothing mounted. */
export function invalidateTemplates(): void {
  version += 1
  for (const listener of [...listeners]) listener()
}

export interface UsePersonaLibraryResult {
  readonly templates: readonly PersonaLibraryTemplate[]
  /** True until the first read settled. */
  readonly loading: boolean
  readonly error: unknown
}

const NONE: readonly PersonaLibraryTemplate[] = []

export function usePersonaLibrary(
  options: { readonly includeArchived?: boolean } = {},
): UsePersonaLibraryResult {
  const includeArchived = options.includeArchived === true
  const signal = useSyncExternalStore(subscribe, () => version)
  const [state, setState] = useState<{
    readonly templates: readonly PersonaLibraryTemplate[] | null
    readonly error: unknown
    readonly settled: boolean
  }>({ templates: null, error: undefined, settled: false })

  useEffect(() => {
    let cancelled = false
    listTemplates(includeArchived)
      .then(templates => {
        if (!cancelled) setState({ templates, error: undefined, settled: true })
      })
      .catch((error: unknown) => {
        if (cancelled) return
        setState(previous => ({ templates: previous.templates, error, settled: true }))
      })
    return () => {
      cancelled = true
    }
  }, [includeArchived, signal])

  return { templates: state.templates ?? NONE, loading: !state.settled, error: state.error }
}
