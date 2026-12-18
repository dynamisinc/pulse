/**
 * features/press/composer/sheet/useReleaseAutosave.ts
 * ---------------------------------------------------------------------------
 * The AMBIENT AUTOSAVE engine of the letterhead sheet (press-room story 07, #743;
 * D4-006, PRS-004). There is no Save button: every edit calls `markDirty(fields)`,
 * the engine debounces (default 1.2 s) and also saves on `flush()` (the sheet calls
 * it on blur). It owns the draft's identity and version:
 *
 *   - the FIRST meaningful edit creates the draft (`POST`, version 0); later saves
 *     `PUT` the version the server last answered with. A blank sheet is never saved.
 *   - saves are SERIALIZED: one request in flight; edits made meanwhile are picked
 *     up by the same loop, so the version chain never forks.
 *   - FAILURE keeps the local text: the state is `error` ("Not saved — retry") and the
 *     fields stay dirty, so `retry()` / the next edit saves them again.
 *   - 409 (a stale version) moves to `conflict` and PAUSES saving. Nothing local is
 *     discarded: `keepMine()` re-saves over the server's copy, `takeTheirs()` hands the
 *     server's copy back for the sheet to adopt. Both are the PIO's explicit choice.
 *
 * `flush()` resolves once every pending edit is saved: `{ ok, release }` (`ok: false`
 * means a failure or a conflict stopped it, `release` is the last server copy or null
 * if nothing was ever saved). Story 08's publish uses it before it publishes, and
 * `adoptRelease` to hand back the DTO a schedule / publish call answered (the version
 * moved), so the next autosave PUTs the right one.
 *
 * Scenario time only: "saved at" is the server's `updatedScenarioTime`, else the
 * exercise clock (`scenarioNow`), never the wall clock (COR-053).
 *
 * World: participant. No UI.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { scenarioNow } from '@/core/clock'
import type { ReleaseAuthorDto, ReleaseOrgDto } from '../../contract'
import {
  fetchRelease,
  isSaveRejection,
  ReleaseConflictError,
  PressApiError,
  saveOnPageHide,
  saveRejectionText,
  transientSaveText,
  useSaveRelease,
} from '../../data'
import {
  attachedAltOf,
  heldImageCount,
  isEditableState,
  isMeaningful,
  toWriteRequest,
  type DraftFields,
} from './draftModel'

export type AutosaveState = 'idle' | 'saving' | 'saved' | 'error' | 'rejected' | 'conflict'

export const AUTOSAVE_DEBOUNCE_MS = 1200

export interface FlushResult {
  /** `false` when a failure or a conflict stopped the save. */
  readonly ok: boolean
  /** The latest server copy, or null when nothing was ever saved. */
  readonly release: ReleaseAuthorDto | null
  /** New images held on the sheet for want of alt text (not saved; story 08 should warn). */
  readonly heldImageCount: number
}

export interface UseReleaseAutosaveOptions {
  readonly initialRelease: ReleaseAuthorDto | null
  readonly orgs: readonly ReleaseOrgDto[]
  readonly debounceMs?: number
  /** Called once, with the new id, when the first save creates the draft. */
  readonly onCreated?: (id: string) => void
}

export interface UseReleaseAutosaveResult {
  readonly state: AutosaveState
  /** Scenario-time ISO of the last successful save, else null. */
  readonly savedAt: string | null
  /**
   * The latest server copy (state, version, schedule, return note), or null before the first
   * save.
   */
  readonly release: ReleaseAuthorDto | null
  /** True while the sheet holds text the server does not (a failed save, even mid-retry). */
  readonly unsaved: boolean
  /** Why a save was refused (`rejected`) or is being retried (`error`), in readable words. */
  readonly note: string | null
  /** Set while `state` is `conflict`: the server's current copy. */
  readonly conflict: ReleaseAuthorDto | null
  markDirty(fields: DraftFields): void
  flush(): Promise<FlushResult>
  retry(): Promise<FlushResult>
  keepMine(): Promise<FlushResult>
  /** After a 409 whose copy could not be read: fetches the server's copy again. */
  reloadConflict(): Promise<void>
  /** Adopts the server's copy: returns it (or null) for the sheet to reload its fields from. */
  takeTheirs(): ReleaseAuthorDto | null
  adoptRelease(release: ReleaseAuthorDto): void
}

export function useReleaseAutosave(options: UseReleaseAutosaveOptions): UseReleaseAutosaveResult {
  const { initialRelease, orgs, debounceMs = AUTOSAVE_DEBOUNCE_MS, onCreated } = options
  const { mutateAsync } = useSaveRelease()

  const [state, setStateValue] = useState<AutosaveState>('idle')
  const [savedAt, setSavedAt] = useState<string | null>(
    initialRelease?.updatedScenarioTime ?? null,
  )
  const [release, setRelease] = useState<ReleaseAuthorDto | null>(initialRelease)
  const [conflict, setConflict] = useState<ReleaseAuthorDto | null>(null)
  const [note, setNote] = useState<string | null>(null)
  // True from a failed / refused / conflicting save until a save lands: the text on the sheet is
  // NOT on the server, even while a retry is in flight (state `saving`). Drives the leave guard.
  const [unsaved, setUnsaved] = useState(false)
  const mountedRef = useRef(true)
  const retriedAfterRef = useRef(false)

  const stateRef = useRef<AutosaveState>('idle')
  const idRef = useRef<string | null>(initialRelease?.id ?? null)
  const versionRef = useRef(initialRelease?.version ?? 0)
  const releaseRef = useRef<ReleaseAuthorDto | null>(initialRelease)
  const fieldsRef = useRef<DraftFields | null>(null)
  const dirtyRef = useRef(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const chainRef = useRef<Promise<FlushResult> | null>(null)
  const optionsRef = useRef({ orgs, onCreated })
  const flushRef = useRef<() => Promise<FlushResult>>(
    () => Promise.resolve({ ok: true, release: null, heldImageCount: 0 }),
  )

  useEffect(() => {
    optionsRef.current = { orgs, onCreated }
  })

  // Locked (scheduled, pending, published, retracted): nothing is saved.
  const isOpenForEdit = useCallback(
    () => releaseRef.current === null || isEditableState(releaseRef.current.state),
    [],
  )

  const isClean = useCallback(
    () => !['conflict', 'error', 'rejected'].includes(stateRef.current),
    [],
  )

  const setState = useCallback((next: AutosaveState) => {
    stateRef.current = next
    setStateValue(next)
  }, [])

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  const result = useCallback((ok: boolean): FlushResult => ({
    ok,
    release: releaseRef.current,
    heldImageCount: fieldsRef.current === null
      ? 0
      : heldImageCount(fieldsRef.current, releaseRef.current),
  }), [])

  const run = useCallback(async (): Promise<FlushResult> => {
    while (dirtyRef.current && stateRef.current !== 'conflict' && isOpenForEdit()) {
      const snapshot = fieldsRef.current
      const org = snapshot
        ? optionsRef.current.orgs.find(o => o.personaId === snapshot.orgPersonaId)
        : undefined
      // A blank sheet is never CREATED; once the draft exists every edit saves, clearing included.
      const blankNew = idRef.current === null && snapshot !== null && !isMeaningful(snapshot)
      if (snapshot === null || org === undefined || blankNew) {
        dirtyRef.current = false
        break
      }
      dirtyRef.current = false
      setNote(null)
      setState('saving')
      const creating = idRef.current === null
      try {
        const saved = await mutateAsync({
          id: idRef.current,
          body: toWriteRequest(
            snapshot,
            org,
            versionRef.current,
            attachedAltOf(releaseRef.current),
          ),
        })
        retriedAfterRef.current = false
        setUnsaved(false)
        idRef.current = saved.id
        versionRef.current = saved.version
        releaseRef.current = saved
        setRelease(saved)
        // Only while the sheet is still on screen: a save that finishes after the PIO left must
        // not pull them back to the composer (the unmount flush still saves).
        if (creating && mountedRef.current) optionsRef.current.onCreated?.(saved.id)
        if (!dirtyRef.current) {
          setSavedAt(saved.updatedScenarioTime ?? scenarioNow().toISOString())
          setState('saved')
        }
      } catch (failure) {
        // The text stays on the sheet and stays dirty: retry (or the next edit) saves it again.
        dirtyRef.current = true
        setUnsaved(true)
        if (failure instanceof ReleaseConflictError) {
          let current = failure.current
          if (current === null && idRef.current !== null) {
            current = await fetchRelease(idRef.current).catch(() => null)
          }
          // Even with no copy to show the version is stale: pause in `conflict` (the prompt offers
          // to load it again) rather than PUT the same stale version on every retry.
          setConflict(current)
          setState('conflict')
          return result(false)
        }
        if (isSaveRejection(failure)) {
          setNote(saveRejectionText(failure.status))
          setState('rejected')
          return result(false)
        }
        const status = failure instanceof PressApiError ? failure.status : null
        setNote(transientSaveText(status))
        setState('error')
        // One timed retry when the server said when (Retry-After); after that, the next edit or
        // an explicit Retry sends again.
        const wait = failure instanceof PressApiError ? failure.retryAfterMs : null
        if (wait !== null && !retriedAfterRef.current) {
          retriedAfterRef.current = true
          clearTimer()
          timerRef.current = setTimeout(() => {
            timerRef.current = null
            void flushRef.current()
          }, wait)
        }
        return result(false)
      }
    }
    return result(isClean())
  }, [clearTimer, isClean, isOpenForEdit, mutateAsync, result, setState])

  const flush = useCallback(async (): Promise<FlushResult> => {
    clearTimer()
    // Re-check after every await: another caller may have started the next save meanwhile, and
    // returning before it lands would hand story 08 a release with a stale version.
    while (chainRef.current !== null) await chainRef.current
    if (!dirtyRef.current || stateRef.current === 'conflict') {
      return result(isClean())
    }
    const chain = run().finally(() => {
      if (chainRef.current === chain) chainRef.current = null
    })
    chainRef.current = chain
    return chain
  }, [clearTimer, isClean, result, run])

  const markDirty = useCallback((fields: DraftFields) => {
    fieldsRef.current = fields
    dirtyRef.current = true
    if (!isOpenForEdit() || stateRef.current === 'conflict') return
    // A refusal does not heal by retrying on every keystroke: only an explicit Retry sends again.
    if (stateRef.current === 'rejected') return
    const savable = releaseRef.current !== null || isMeaningful(fields)
    if (savable && stateRef.current !== 'error') setState('saving')
    clearTimer()
    timerRef.current = setTimeout(() => {
      timerRef.current = null
      void flush()
    }, debounceMs)
  }, [clearTimer, debounceMs, flush, isOpenForEdit, setState])

  const keepMine = useCallback(async (): Promise<FlushResult> => {
    const current = conflict
    // A server copy that is now locked (scheduled / published by an org-mate) cannot be saved over.
    if (current !== null && !isEditableState(current.state)) return result(false)
    if (current !== null) {
      versionRef.current = current.version
      releaseRef.current = current
      setRelease(current)
    }
    setConflict(null)
    dirtyRef.current = true
    setState('saving')
    return flush()
  }, [conflict, flush, result, setState])

  const reloadConflict = useCallback(async (): Promise<void> => {
    if (idRef.current === null) return
    const current = await fetchRelease(idRef.current).catch(() => null)
    if (current !== null) setConflict(current)
  }, [])

  const takeTheirs = useCallback((): ReleaseAuthorDto | null => {
    const current = conflict
    clearTimer()
    dirtyRef.current = false
    setConflict(null)
    setUnsaved(false)
    if (current === null) return null
    versionRef.current = current.version
    releaseRef.current = current
    idRef.current = current.id
    setRelease(current)
    setSavedAt(current.updatedScenarioTime ?? scenarioNow().toISOString())
    setState('saved')
    return current
  }, [clearTimer, conflict, setState])

  const adoptRelease = useCallback((next: ReleaseAuthorDto) => {
    idRef.current = next.id
    versionRef.current = next.version
    releaseRef.current = next
    setRelease(next)
  }, [])

  // Best effort on the way out (a route change, a swap of draft): save what is pending. The save
  // still happens after unmount, but `mountedRef` keeps it from navigating the person back.
  useEffect(() => {
    flushRef.current = flush
  })
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      void flushRef.current()
    }
  }, [])

  // Leaving the page with text that is not saved: warn (beforeunload) and try to save (pagehide).
  useEffect(() => {
    const unsaved = () => dirtyRef.current || !isClean()
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!unsaved()) return
      event.preventDefault()
      event.returnValue = ''
    }
    // An XHR is cancelled by an unload, so the last save goes out as a keepalive fetch (best
    // effort; the unload warning above is the net). Not while a save is already in flight.
    const onPageHide = () => {
      const snapshot = fieldsRef.current
      if (!dirtyRef.current || snapshot === null || chainRef.current !== null) return
      if (!isOpenForEdit() || stateRef.current === 'conflict') return
      const org = optionsRef.current.orgs.find(o => o.personaId === snapshot.orgPersonaId)
      if (org === undefined || (idRef.current === null && !isMeaningful(snapshot))) return
      saveOnPageHide(
        idRef.current,
        toWriteRequest(snapshot, org, versionRef.current, attachedAltOf(releaseRef.current)),
      )
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    window.addEventListener('pagehide', onPageHide)
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload)
      window.removeEventListener('pagehide', onPageHide)
    }
  }, [isClean, isOpenForEdit])

  return useMemo(() => ({
    state,
    savedAt,
    release,
    unsaved,
    note,
    conflict,
    markDirty,
    flush,
    retry: flush,
    keepMine,
    reloadConflict,
    takeTheirs,
    adoptRelease,
  }), [
    state, savedAt, release, unsaved, note, conflict, markDirty, flush, keepMine, reloadConflict,
    takeTheirs, adoptRelease,
  ])
}
