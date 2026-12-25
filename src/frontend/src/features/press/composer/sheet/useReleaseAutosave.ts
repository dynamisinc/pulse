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
 * EXERCISE ENDED (story 11): nothing more is written; the text stays dirty on the sheet, so
 * leaving still warns. A save that was in flight and is refused says the exercise has ended.
 *
 * Scenario time only: "saved at" is the server's `updatedScenarioTime`, else the
 * exercise clock (`scenarioNow`), never the wall clock (COR-053).
 *
 * World: participant. No UI.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { scenarioNow } from '@/core/clock'
import { isPageIdentityCurrent } from '@/core/auth/tokenStore'
import {
  EXERCISE_ENDED_WRITE_MESSAGE,
  useExerciseEndedFlag,
} from '@/features/participant-shell/writeGate'
import { IDENTITY_CHANGED_NOTE } from './identityNote'
import type { ReleaseAuthorDto, ReleaseOrgDto } from '../../contract'
import {
  fetchRelease,
  isSaveRejection,
  ReleaseConflictError,
  PressApiError,
  ReleaseCommittedError,
  ReleaseCommitUnknownError,
  saveRejectionText,
  transientSaveText,
  useSaveRelease,
} from '../../data'
import {
  attachedAltOf,
  describeChanges,
  heldImageCount,
  isEditableState,
  isMeaningful,
  toWriteRequest,
  type DraftFields,
} from './draftModel'

/**
 * `reload`: nothing more can be saved from this page and a Retry cannot help (another tab signed
 * in as someone else, a create whose outcome is unknown or unreadable, an organization this
 * person can no longer release as). The status offers Reload, not Retry.
 */
export type AutosaveState =
  'idle' | 'saving' | 'saved' | 'error' | 'rejected' | 'conflict' | 'reload'

export const AUTOSAVE_DEBOUNCE_MS = 1200

const NO_ORG_NOTE
  = 'This draft belongs to an organization you can no longer release as. Reload to continue.'
const COMMIT_UNKNOWN_NOTE
  = 'The draft may have been saved, but this page cannot tell. Copy your text before you reload.'
const COMMITTED_UNREADABLE_NOTE
  = 'Your draft was saved, but it could not be loaded. Reload to keep editing.'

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
  /** True while the FIRST save (the create) is in flight: the organization cannot change. */
  readonly creating: boolean
  /** The organization the draft was created under, once a draft exists (it never changes). */
  readonly lockedOrgPersonaId: string | null
  /** True while the sheet holds text the server does not (a failed save, even mid-retry). */
  readonly unsaved: boolean
  /** Why a save was refused (`rejected`) or is being retried (`error`), in readable words. */
  readonly note: string | null
  /** Set while `state` is `conflict`: the server's current copy. */
  readonly conflict: ReleaseAuthorDto | null
  markDirty(fields: DraftFields): void
  flush(): Promise<FlushResult>
  /** An explicit Retry: the only thing that re-sends a body the server refused. */
  retry(): Promise<FlushResult>
  keepMine(): Promise<FlushResult>
  /** After a 409 whose copy could not be read: fetches the server's copy again. */
  reloadConflict(): Promise<ReleaseAuthorDto | null>
  /** Adopts the server's copy: returns it (or null) for the sheet to reload its fields from. */
  takeTheirs(): ReleaseAuthorDto | null
  adoptRelease(release: ReleaseAuthorDto): void
  /**
   * A publish verb answered 409: pause in `conflict` with the server's copy (story 08).
   * The LIVE sheet is compared (typing may go on while the refused request is in flight);
   * `rendered` is used only if nothing has been typed. A sheet that is not their copy holds
   * text the server does not have, even when every edit was saved before they wrote over it.
   */
  reportConflict(
    current: ReleaseAuthorDto,
    rendered: DraftFields,
    org: ReleaseOrgDto | undefined,
  ): void
  /** Read NOW (not at the last render): false once a locked release has been adopted. */
  isOpenForEdit(): boolean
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
  const [creating, setCreating] = useState(false)
  const [lockedOrg, setLockedOrg] = useState<string | null>(initialRelease?.orgPersonaId ?? null)
  const orgLockRef = useRef<string | null>(initialRelease?.orgPersonaId ?? null)
  const mountedRef = useRef(true)
  const retriedAfterRef = useRef(false)
  const ended = useExerciseEndedFlag()
  const endedRef = useRef(ended)
  useEffect(() => {
    endedRef.current = ended
  }, [ended])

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
    () => !['conflict', 'error', 'rejected', 'reload'].includes(stateRef.current),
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
    while (
      dirtyRef.current && !endedRef.current && stateRef.current !== 'conflict' && isOpenForEdit()
    ) {
      const snapshot = fieldsRef.current
      // Once the draft exists the server's org is the only one that can be sent (a PUT that
      // changes it is a 400); the sheet snaps its chip back to it.
      const org = snapshot
        ? optionsRef.current.orgs.find(
          o => o.personaId === (orgLockRef.current ?? snapshot.orgPersonaId),
        )
        : undefined
      // A blank sheet is never CREATED; once the draft exists every edit saves, clearing included.
      const blankNew = idRef.current === null && snapshot !== null && !isMeaningful(snapshot)
      if (snapshot !== null && org === undefined && !blankNew) {
        // The draft's organization is not one this person can release as (any more): saving
        // would silently stop. Say so.
        setNote(NO_ORG_NOTE)
        setUnsaved(true)
        setState('reload')
        return result(false)
      }
      if (snapshot === null || org === undefined || blankNew) {
        dirtyRef.current = false
        break
      }
      // Another tab signed in as someone else: this page must not write under that token.
      if (!isPageIdentityCurrent()) {
        setNote(IDENTITY_CHANGED_NOTE)
        setUnsaved(true)
        setState('reload')
        return result(false)
      }
      dirtyRef.current = false
      setNote(null)
      setState('saving')
      const creating = idRef.current === null
      if (creating) setCreating(true)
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
        setCreating(false)
        orgLockRef.current = saved.orgPersonaId
        setLockedOrg(saved.orgPersonaId)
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
        setCreating(false)
        if (failure instanceof ReleaseCommitUnknownError) {
          // The 500 named an id we cannot use: the draft may exist. Never POST again on our own.
          // The text may exist nowhere: keep it dirty and unsaved so leaving prompts. A reload
          // checks nothing (the address is still /press/compose and there is no drafts list).
          setNote(COMMIT_UNKNOWN_NOTE)
          setState('reload')
          return result(false)
        }
        if (failure instanceof ReleaseCommittedError) {
          // The create COMMITTED (story 04): the draft exists, so never POST again. Adopt its id
          // and the address, then re-read it. Its version is the server's to say (a create with a
          // PDF is already past 1), so a failed re-read stops here for a reload; it never guesses.
          idRef.current = failure.id
          orgLockRef.current = snapshot.orgPersonaId
          setLockedOrg(snapshot.orgPersonaId)
          if (mountedRef.current) optionsRef.current.onCreated?.(failure.id)
          const copy = await fetchRelease(failure.id).catch(() => null)
          if (copy === null) {
            // Saved, unless more was typed while the create was in flight.
            const typedSince = fieldsRef.current !== snapshot
            dirtyRef.current = typedSince
            setUnsaved(typedSince)
            setNote(COMMITTED_UNREADABLE_NOTE)
            setState('reload')
            return result(false)
          }
          versionRef.current = copy.version
          releaseRef.current = copy
          setRelease(copy)
          if (fieldsRef.current === snapshot) {
            // Nothing was typed since the POST: the server's copy IS the sheet. No second write.
            dirtyRef.current = false
            setUnsaved(false)
            setSavedAt(copy.updatedScenarioTime ?? scenarioNow().toISOString())
            setState('saved')
            return result(true)
          }
          continue
        }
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
          setNote(endedRef.current && failure.status === 403
            ? EXERCISE_ENDED_WRITE_MESSAGE
            : saveRejectionText(failure.status))
          setState('rejected')
          return result(false)
        }
        const status = failure instanceof PressApiError ? failure.status : null
        // One timed retry when the server said when (Retry-After); after that, the next edit or
        // an explicit Retry sends again. Never armed on a hook that has unmounted.
        const wait = failure instanceof PressApiError ? failure.retryAfterMs : null
        const armed = wait !== null && !retriedAfterRef.current && mountedRef.current
        setNote(transientSaveText(status, armed))
        setState('error')
        if (armed) {
          retriedAfterRef.current = true
          clearTimer()
          timerRef.current = setTimeout(() => {
            timerRef.current = null
            void flushRef.current()
          }, wait ?? 0)
        }
        return result(false)
      }
    }
    return result(isClean() && !(endedRef.current && dirtyRef.current))
  }, [clearTimer, isClean, isOpenForEdit, mutateAsync, result, setState])

  const flushWith = useCallback(async (explicit: boolean): Promise<FlushResult> => {
    clearTimer()
    // Re-check after every await: another caller may have started the next save meanwhile, and
    // returning before it lands would hand story 08 a release with a stale version.
    while (chainRef.current !== null) await chainRef.current
    if (!dirtyRef.current || stateRef.current === 'conflict' || stateRef.current === 'reload') {
      return result(isClean())
    }
    if (endedRef.current) return result(false)
    // A refused body is not re-sent by a blur or an unmount: only an explicit Retry sends it.
    if (stateRef.current === 'rejected' && !explicit) return result(false)
    const chain = run().finally(() => {
      if (chainRef.current === chain) chainRef.current = null
    })
    chainRef.current = chain
    return chain
  }, [clearTimer, isClean, result, run])

  const flush = useCallback(() => flushWith(false), [flushWith])
  const retry = useCallback(() => flushWith(true), [flushWith])

  const markDirty = useCallback((fields: DraftFields) => {
    fieldsRef.current = fields
    dirtyRef.current = true
    if (stateRef.current === 'conflict') setUnsaved(true)
    if (!isOpenForEdit() || stateRef.current === 'conflict' || stateRef.current === 'reload') return
    // A failed FIRST save followed by clearing the sheet to blank: nothing is left to save.
    if (
      idRef.current === null && !isMeaningful(fields) && chainRef.current === null
      && ['error', 'rejected', 'saving'].includes(stateRef.current)
    ) {
      clearTimer()
      dirtyRef.current = false
      setUnsaved(false)
      setNote(null)
      setState('idle')
      return
    }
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
    // Backstop: only a live conflict can be resolved.
    if (stateRef.current !== 'conflict') return result(false)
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

  const reloadConflict = useCallback(async (): Promise<ReleaseAuthorDto | null> => {
    if (idRef.current === null) return null
    const current = await fetchRelease(idRef.current).catch(() => null)
    if (current !== null) setConflict(current)
    return current
  }, [])

  const takeTheirs = useCallback((): ReleaseAuthorDto | null => {
    if (stateRef.current !== 'conflict') return null
    const current = conflict
    clearTimer()
    dirtyRef.current = false
    // The sheet is about to show their copy: what was typed before is no longer the sheet.
    fieldsRef.current = null
    setConflict(null)
    setUnsaved(false)
    if (current === null) return null
    versionRef.current = current.version
    releaseRef.current = current
    idRef.current = current.id
    orgLockRef.current = current.orgPersonaId
    setLockedOrg(current.orgPersonaId)
    setRelease(current)
    setSavedAt(current.updatedScenarioTime ?? scenarioNow().toISOString())
    setState('saved')
    return current
  }, [clearTimer, conflict, setState])

  const adoptRelease = useCallback((next: ReleaseAuthorDto) => {
    idRef.current = next.id
    versionRef.current = next.version
    releaseRef.current = next
    orgLockRef.current = next.orgPersonaId
    setLockedOrg(next.orgPersonaId)
    setRelease(next)
  }, [])

  const reportConflict = useCallback((
    current: ReleaseAuthorDto,
    rendered: DraftFields,
    org: ReleaseOrgDto | undefined,
  ) => {
    clearTimer()
    // Never put an older sheet back over what has been typed since that render.
    const live = fieldsRef.current ?? rendered
    fieldsRef.current = live
    const differs = describeChanges(live, current, org).length > 0
    // Nothing writes during a conflict; `keepMine` / `takeTheirs` settle this.
    dirtyRef.current = dirtyRef.current || differs
    setConflict(current)
    setUnsaved(dirtyRef.current)
    setState('conflict')
  }, [clearTimer, setState])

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

  // Leaving the page with text that is not saved: warn (beforeunload). There is deliberately no
  // pagehide save (a keepalive fetch was cut as a scope decision): the debounce, the unmount flush
  // and this warning are the nets; a hard close past the warning can lose one debounce window.
  useEffect(() => {
    // In `reload`, `dirtyRef` says whether the sheet holds text the server may lack (a committed
    // but unreadable create clears it unless more was typed; an unknown commit keeps it set).
    // A conflict is the same: `dirtyRef` says whether there is anything to lose.
    const unsaved = () => (
      stateRef.current === 'reload' || stateRef.current === 'conflict'
        ? dirtyRef.current
        : (dirtyRef.current || !isClean())
    )
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      // A changed identity reloads this tab on purpose (crossTabSessionSync): never hold it up.
      if (!isPageIdentityCurrent() || !unsaved()) return
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload)
    }
  }, [isClean])

  return useMemo(() => ({
    state,
    savedAt,
    release,
    unsaved,
    note,
    conflict,
    markDirty,
    flush,
    retry,
    creating,
    lockedOrgPersonaId: lockedOrg,
    keepMine,
    reloadConflict,
    takeTheirs,
    adoptRelease,
    reportConflict,
    isOpenForEdit,
  }), [
    state, savedAt, release, unsaved, note, conflict, markDirty, flush, retry, creating, lockedOrg,
    keepMine, reloadConflict,
    takeTheirs, adoptRelease, reportConflict, isOpenForEdit,
  ])
}
