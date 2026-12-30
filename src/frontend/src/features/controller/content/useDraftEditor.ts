/**
 * features/controller/content/useDraftEditor.ts
 * ---------------------------------------------------------------------------
 * The editor shell's draft state machine (STAFF world, no UI): the working copy, AUTOSAVE, the
 * `version` concurrency token, server validation messages and 409 conflict handling.
 *
 * MODES
 *  - 'create'  nothing is on the server yet. The first save (autosave once there is an outlet and a
 *              headline, or "Save draft") POSTs, adopts the new item and flips to 'edit'.
 *  - 'edit'    a draft or scheduled item. Every change is autosaved (debounced) with a PUT carrying
 *              the version last read; a successful save adopts the new version.
 *  - 'revise'  a PUBLISHED item. Changes stay LOCAL and are never autosaved: a published item only
 *              changes through the Revise dialog. `save()` is a no-op here.
 *
 * SEEDING. `seed(patch)` fills a NEW, untouched draft from a link without counting it as a change:
 * no autosave, "No changes yet", nothing to flush on leaving; the values ride the first real save.
 * Once the draft has been edited or saved it behaves as `change`, so the values are still sent.
 *
 * NOTHING PUBLISHES ON A SAVE. This hook only ever calls `create` and `update`, which the server
 * keeps as a draft (or a scheduled item, edited in place).
 *
 * SAVE STATE (shown ambiently by the shell): idle -> dirty -> saving -> saved | error | conflict.
 *  - error     the server refused (a 400): `validation.messages` carries its words; the draft stays
 *              dirty and autosave pauses until the next edit.
 *  - conflict  a 409 (a stale version, or the item moved on): autosave STOPS. `conflict` carries
 *              the server's message and the item as it is now; `reload()` adopts it, discarding
 *              local edits.
 *
 * Edits made while a save is in flight are never lost: the draft keeps them, the version advances,
 * and the state returns to dirty so the next autosave sends them.
 *
 * SYNCHRONOUS REFS (story 17 review H-2). `draftRef` / `itemRef` are the source of truth and are
 * written the moment something changes (in `change`, `adopt`, a save result), never after a render.
 * So an editor that calls `onChange(patch)` and then `onSave()` in the SAME
 * handler saves the patched
 * body, and Publish then publishes it.
 *
 * SAVES ARE SERIALIZED (review M-1). Every `save()` joins ONE promise chain; each link reads the
 * refs when it RUNS, so a save queued behind an in-flight one uses the version the previous one
 * returned (and sends nothing at all when the previous one already covered the change). No two PUTs
 * ever carry the same version.
 *
 * LEAVING (review M-2). `hasPendingChanges()` + `save()` let the shell flush before "Back to list";
 * unmounting also flushes a pending create / edit draft (a revise draft is only held locally, so
 * the shell confirms before discarding it).
 *
 * `draftEpoch` (editor contract) changes ONLY when the draft is replaced wholesale (`adopt`,
 * `reload`, `overwrite`), never for an ordinary change or a save's version advance, so a rich-text
 * editor can tell an external reset from the echo of its own change.
 *
 * CONFLICT (review M-6). `overwrite()` keeps what the controller typed and re-sends it
 * on top of the
 * server's current version (the 409 body's item), after the shell's confirmation.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  ChannelContentStaffDto,
  ContentKind,
  ContentWriteRequest,
} from '@/features/channels/contract'
import { useOptionalSession } from '@/core/auth'
import { getContentKindEditor } from './kindEditors'
import type { ContentEditorMode, ContentSaveState, ContentValidation } from './kindEditors'
import { errorMessages } from './contentErrors'
import { blankDraft, isCreatable, toWriteRequest } from './draftModel'
import { useContentActions } from './useContentData'
import { ContentApiError } from './types'

/** How long the draft must sit still before it autosaves. */
export const AUTOSAVE_DELAY_MS = 1200

export interface DraftConflict {
  readonly messages: readonly string[]
  /** The item as the server has it now, when the 409 carried it. */
  readonly current: ChannelContentStaffDto | null
}

export interface UseDraftEditorOptions {
  readonly kind: ContentKind
  /** The saved item to edit/revise, or `null` for a new draft. */
  readonly initialItem: ChannelContentStaffDto | null
  /** The outlet a new draft starts with (may be '' until outlets load). */
  readonly defaultOutletId: string
  /**
   * Holds the autosave (no timer fires) while true: set while a publish / schedule
   * dialog is open, so
   * the text on screen is the text that goes live and no PUT trails the publish.
   */
  readonly hold?: boolean
  /** Called with the server's words when the flush on unmount fails (the text would be lost). */
  readonly onFlushFailed?: (messages: readonly string[]) => void
}

export interface UseDraftEditorResult {
  readonly mode: ContentEditorMode
  readonly draft: ContentWriteRequest
  readonly item: ChannelContentStaffDto | null
  readonly saveState: ContentSaveState
  readonly validation: ContentValidation
  readonly conflict: DraftConflict | null
  /** Changes only when the draft is replaced wholesale (adopt, reload, overwrite). */
  readonly draftEpoch: number
  /** Merges a change into the draft (any field, including the shell-owned ones). */
  readonly change: (patch: Partial<Omit<ContentWriteRequest, 'kind' | 'version'>>) => void
  /** Fills an untouched new draft without marking it changed (header: SEEDING). */
  readonly seed: (patch: Parameters<UseDraftEditorResult['change']>[0]) => void
  /**
   * Saves now. Never publishes. Resolves `true` when the draft is on the server (or there was
   * nothing to save), `false` when the save was refused or hit a conflict.
   */
  readonly save: () => Promise<boolean>
  /**
   * The working copy right now (the ref, so it is current inside the handler that just changed it).
   */
  readonly draftNow: () => ContentWriteRequest
  /** The item as last read from the server, current inside the handler that just saved it. */
  readonly itemNow: () => ChannelContentStaffDto | null
  /**
   * Takes the server's answer to a feature / unfeature: only the item and the draft's featured rank
   * and version change. The working draft is kept (held revise edits survive) and
   * `draftEpoch` does not move.
   */
  readonly adoptFeatured: (next: ChannelContentStaffDto) => void
  /** Whether something was changed since the last save / adopt (read at call time). */
  readonly hasPendingChanges: () => boolean
  /** Marks everything as discarded so leaving does not flush it (the shell's "Discard changes"). */
  readonly discardPending: () => void
  /** Adopts the server's current item and drops local edits (the 409 reload prompt). */
  readonly reload: () => Promise<void>
  /**
   * Keeps what was typed and re-sends it over the server's current version (the 409 body's item,
   * or a fresh read). For a published item no PUT is made: the version advances and the held
   * changes stay for the next revise. Resolves `true` when the conflict is cleared.
   */
  readonly overwrite: () => Promise<boolean>
  /** Adopts an item the shell obtained elsewhere (after a revise, a feature, a publish ...). */
  readonly adopt: (item: ChannelContentStaffDto) => void
  /** Surfaces a 409 raised outside this hook (the Revise dialog). */
  readonly reportConflict: (
    current: ChannelContentStaffDto | null,
    messages: readonly string[],
  ) => void
}

const NO_MESSAGES: ContentValidation = { messages: [] }

export function useDraftEditor({
  kind,
  initialItem,
  defaultOutletId,
  hold = false,
  onFlushFailed,
}: UseDraftEditorOptions): UseDraftEditorResult {
  const actions = useContentActions()
  // Whether there is a signed-in session (read at unmount from a ref, so a sign-out that unmounts
  // this view is seen as "no session" and no PUT is attempted with dead credentials).
  const hasSession = useOptionalSession() !== undefined
  const hasSessionRef = useRef(hasSession)
  const onFlushFailedRef = useRef(onFlushFailed)
  const [item, setItem] = useState<ChannelContentStaffDto | null>(initialItem)
  const [draft, setDraft] = useState<ContentWriteRequest>(() =>
    initialItem ? toWriteRequest(initialItem) : blankDraft(kind, defaultOutletId))
  const [saveState, setSaveState] = useState<ContentSaveState>('idle')
  const [validation, setValidation] = useState<ContentValidation>(NO_MESSAGES)
  const [conflict, setConflictState] = useState<DraftConflict | null>(null)
  const [draftEpoch, setDraftEpoch] = useState(0)

  const mode: ContentEditorMode = item === null ? 'create' : item.status === 'published' ? 'revise' : 'edit'

  // Refs are the source of truth: written synchronously wherever the value changes.
  const draftRef = useRef(draft)
  const itemRef = useRef(item)
  const conflictRef = useRef<DraftConflict | null>(null)
  const changeCount = useRef(0)
  const lastSaved = useRef(0)
  const chain = useRef<Promise<boolean>>(Promise.resolve(true))
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** The words of the last refused save, for the flush-on-unmount report. */
  const lastFailure = useRef<readonly string[]>([])

  const clearTimer = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current)
    timer.current = null
  }, [])

  const writeDraft = useCallback((next: ContentWriteRequest): void => {
    draftRef.current = next
    setDraft(next)
  }, [])

  const writeItem = useCallback((next: ChannelContentStaffDto | null): void => {
    itemRef.current = next
    setItem(next)
  }, [])

  const writeConflict = useCallback((next: DraftConflict | null): void => {
    conflictRef.current = next
    setConflictState(next)
  }, [])

  // A new draft takes the default outlet as soon as outlets load (it is '' until then).
  useEffect(() => {
    if (itemRef.current === null && draftRef.current.outletId === '' && defaultOutletId !== '') {
      writeDraft({ ...draftRef.current, outletId: defaultOutletId })
    }
  }, [defaultOutletId, writeDraft])

  /** One save, run when its turn comes on the chain. Never throws. */
  const runSave = useCallback(async (): Promise<boolean> => {
    if (conflictRef.current !== null) return false
    const current = itemRef.current
    // Only a draft or scheduled item is saved in place. A published item changes through the Revise
    // dialog, a retracted one only by restore: neither has anything to save here.
    if (current !== null && current.status !== 'draft' && current.status !== 'scheduled') return true
    if (current === null && !isCreatable(draftRef.current)) {
      setSaveState('error')
      setValidation({ messages: [`Choose ${getContentKindEditor(draftRef.current.kind)?.ownsOutlet === true ? 'an organization' : 'an outlet'} and enter a headline before saving.`] })
      return false
    }
    // Nothing new since the last successful save: no empty revision (the server logs every edit).
    if (current !== null && changeCount.current === lastSaved.current) return true
    setSaveState('saving')
    setValidation(NO_MESSAGES)
    // Snapshot the body and the counter TOGETHER (both are refs, current at this instant).
    const startedAt = changeCount.current
    const body = draftRef.current
    try {
      const saved = current === null
        ? await actions.create(body)
        : await actions.update(current.id, { ...body, version: current.version })
      writeItem(saved)
      // Keep whatever was typed meanwhile; only the concurrency token advances.
      writeDraft({ ...draftRef.current, version: saved.version })
      lastSaved.current = startedAt
      setSaveState(changeCount.current === startedAt ? 'saved' : 'dirty')
      return true
    } catch (error) {
      lastFailure.current = errorMessages(error)
      if (error instanceof ContentApiError && error.kind === 'conflict') {
        writeConflict({ messages: lastFailure.current, current: error.current })
        setSaveState('conflict')
      } else {
        setValidation({ messages: lastFailure.current })
        setSaveState('error')
      }
      return false
    }
  }, [actions, writeConflict, writeDraft, writeItem])

  const save = useCallback((): Promise<boolean> => {
    clearTimer()
    const next = chain.current.then(runSave, runSave)
    chain.current = next
    return next
  }, [clearTimer, runSave])

  // Autosave: debounce after the last change, only while dirty, never in conflict, never in revise.
  useEffect(() => {
    if (saveState !== 'dirty' || hold) return undefined
    if (mode === 'revise') return undefined
    if (mode === 'create' && !isCreatable(draft)) return undefined
    clearTimer()
    timer.current = setTimeout(() => { void save() }, AUTOSAVE_DELAY_MS)
    return clearTimer
  }, [draft, saveState, mode, hold, save, clearTimer])

  // Leaving the editor must not drop a pending create / edit draft (a revise draft is held locally
  // and the shell asks before discarding it).
  const flushOnUnmount = useRef<() => void>(() => undefined)
  useEffect(() => {
    hasSessionRef.current = hasSession
    onFlushFailedRef.current = onFlushFailed
  }, [hasSession, onFlushFailed])
  useEffect(() => {
    flushOnUnmount.current = () => {
      if (!hasSessionRef.current) return
      const current = itemRef.current
      const pending = changeCount.current !== lastSaved.current
      const savable = current === null ? isCreatable(draftRef.current) : current.status !== 'published'
      if (!pending || !savable || conflictRef.current !== null) return
      // Fire and forget, but never silently: a refusal is reported through the notice callback.
      void save().then(ok => {
        if (ok) return
        onFlushFailedRef.current?.(
          lastFailure.current.length > 0 ? lastFailure.current : ['Your last changes could not be saved.'],
        )
      })
    }
  }, [save])
  useEffect(() => () => {
    clearTimer()
    flushOnUnmount.current()
  }, [clearTimer])

  const change = useCallback((patch: Partial<Omit<ContentWriteRequest, 'kind' | 'version'>>): void => {
    changeCount.current += 1
    writeDraft({ ...draftRef.current, ...patch })
    setSaveState(state => (state === 'conflict' ? state : 'dirty'))
  }, [writeDraft])

  const seed = useCallback((patch: Parameters<typeof change>[0]): void => {
    const untouched = itemRef.current === null && changeCount.current === lastSaved.current
    if (untouched) writeDraft({ ...draftRef.current, ...patch })
    else change(patch)
  }, [change, writeDraft])

  const adopt = useCallback((next: ChannelContentStaffDto): void => {
    clearTimer()
    writeItem(next)
    writeDraft(toWriteRequest(next))
    changeCount.current += 1
    lastSaved.current = changeCount.current
    writeConflict(null)
    setValidation(NO_MESSAGES)
    setSaveState('saved')
    setDraftEpoch(epoch => epoch + 1)
  }, [clearTimer, writeConflict, writeDraft, writeItem])

  const adoptFeatured = useCallback((next: ChannelContentStaffDto): void => {
    writeItem(next)
    writeDraft({ ...draftRef.current, featuredRank: next.featuredRank, version: next.version })
  }, [writeDraft, writeItem])

  const reload = useCallback(async (): Promise<void> => {
    const known = conflictRef.current?.current ?? null
    if (known !== null) {
      adopt(known)
      return
    }
    const id = itemRef.current?.id
    if (id === undefined) return
    try {
      adopt(await actions.get(id))
    } catch (error) {
      setValidation({ messages: errorMessages(error) })
    }
  }, [actions, adopt])

  const overwrite = useCallback(async (): Promise<boolean> => {
    const id = itemRef.current?.id
    if (id === undefined) return false
    clearTimer()
    try {
      const latest = conflictRef.current?.current ?? await actions.get(id)
      const mine = { ...draftRef.current, version: latest.version }
      setSaveState('saving')
      setValidation(NO_MESSAGES)
      if (latest.status === 'draft' || latest.status === 'scheduled') {
        const saved = await actions.update(id, mine)
        writeItem(saved)
        writeDraft({ ...mine, version: saved.version })
        changeCount.current += 1
        lastSaved.current = changeCount.current
        setSaveState('saved')
      } else {
        // Published (revised through the dialog) or retracted: no PUT. The held changes stay and
        // ride the next revise on top of the server's current version.
        writeItem(latest)
        writeDraft(mine)
        setSaveState('dirty')
      }
      writeConflict(null)
      setDraftEpoch(epoch => epoch + 1)
      return true
    } catch (error) {
      if (error instanceof ContentApiError && error.kind === 'conflict') {
        writeConflict({ messages: errorMessages(error), current: error.current })
        setSaveState('conflict')
      } else {
        setValidation({ messages: errorMessages(error) })
        setSaveState('conflict')
      }
      return false
    }
  }, [actions, clearTimer, writeConflict, writeDraft, writeItem])

  const reportConflict = useCallback((
    current: ChannelContentStaffDto | null,
    messages: readonly string[],
  ): void => {
    writeConflict({ messages, current })
    setSaveState('conflict')
  }, [writeConflict])

  const itemNow = useCallback((): ChannelContentStaffDto | null => itemRef.current, [])
  const draftNow = useCallback((): ContentWriteRequest => draftRef.current, [])
  const hasPendingChanges = useCallback(
    (): boolean => changeCount.current !== lastSaved.current,
    [],
  )

  const discardPending = useCallback((): void => {
    clearTimer()
    lastSaved.current = changeCount.current
  }, [clearTimer])

  return useMemo(
    () => ({
      mode, draft, item, saveState, validation, conflict, draftEpoch,
      change, seed, save, draftNow, itemNow, adoptFeatured, hasPendingChanges, discardPending,
      reload, overwrite, adopt, reportConflict,
    }),
    [
      mode, draft, item, saveState, validation, conflict, draftEpoch,
      change, seed, save, draftNow, itemNow, adoptFeatured, hasPendingChanges, discardPending,
      reload, overwrite, adopt, reportConflict,
    ],
  )
}
