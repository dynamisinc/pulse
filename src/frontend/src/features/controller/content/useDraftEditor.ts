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
 * NOTHING PUBLISHES ON A SAVE. This hook only ever calls `create` and `update`, which the server
 * keeps as a draft (or a scheduled item, edited in place).
 *
 * SAVE STATE (shown ambiently by the shell): idle -> dirty -> saving -> saved | error | conflict.
 *  - error     the server refused (a 400): `validation.messages` carries its words; the draft stays
 *              dirty and autosave pauses until the next edit.
 *  - conflict  a 409 (a stale version, or the item moved on): autosave STOPS. `conflict` carries the
 *              server's message and the item as it is now; `reload()` adopts it, discarding local edits.
 *
 * Edits made while a save is in flight are never lost: the draft keeps them, the version advances,
 * and the state returns to dirty so the next autosave sends them.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type {
  ChannelContentStaffDto,
  ContentKind,
  ContentWriteRequest,
} from '@/features/channels/contract'
import type { ContentSaveState, ContentValidation } from './kindEditors'
import { errorMessages } from './contentErrors'
import { blankDraft, isCreatable, toWriteRequest } from './draftModel'
import { useContentActions } from './useContentData'
import { ContentApiError } from './types'
import type { ContentEditorMode } from './kindEditors'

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
}

export interface UseDraftEditorResult {
  readonly mode: ContentEditorMode
  readonly draft: ContentWriteRequest
  readonly item: ChannelContentStaffDto | null
  readonly saveState: ContentSaveState
  readonly validation: ContentValidation
  readonly conflict: DraftConflict | null
  /** Merges a change into the draft (any field, including the shell-owned ones). */
  readonly change: (patch: Partial<Omit<ContentWriteRequest, 'kind' | 'version'>>) => void
  /**
   * Saves now. Never publishes. Resolves `true` when the draft is on the server (or there was
   * nothing to save), `false` when the save was refused or hit a conflict.
   */
  readonly save: () => Promise<boolean>
  /** Adopts the server's current item and drops local edits (the 409 reload prompt). */
  readonly reload: () => Promise<void>
  /** Adopts an item the shell obtained elsewhere (after a revise, a feature, a publish ...). */
  readonly adopt: (item: ChannelContentStaffDto) => void
  /** Surfaces a 409 raised outside this hook (the Revise dialog). */
  readonly reportConflict: (current: ChannelContentStaffDto | null, messages: readonly string[]) => void
}

const NO_MESSAGES: ContentValidation = { messages: [] }

export function useDraftEditor({
  kind,
  initialItem,
  defaultOutletId,
}: UseDraftEditorOptions): UseDraftEditorResult {
  const actions = useContentActions()
  const [item, setItem] = useState<ChannelContentStaffDto | null>(initialItem)
  const [draft, setDraft] = useState<ContentWriteRequest>(() =>
    initialItem ? toWriteRequest(initialItem) : blankDraft(kind, defaultOutletId))
  const [saveState, setSaveState] = useState<ContentSaveState>('idle')
  const [validation, setValidation] = useState<ContentValidation>(NO_MESSAGES)
  const [conflict, setConflict] = useState<DraftConflict | null>(null)

  const mode: ContentEditorMode = item === null ? 'create' : item.status === 'published' ? 'revise' : 'edit'

  // Refs so the debounced save and an in-flight save always see the latest values.
  const draftRef = useRef(draft)
  const itemRef = useRef(item)
  const changeCount = useRef(0)
  const inflight = useRef<Promise<boolean> | null>(null)
  const lastSaved = useRef(0)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Keep the refs current AFTER each render (never write a ref during render).
  useLayoutEffect(() => {
    draftRef.current = draft
    itemRef.current = item
  })

  const clearTimer = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current)
    timer.current = null
  }, [])

  useEffect(() => clearTimer, [clearTimer])

  // A new draft takes the default outlet as soon as outlets load (it is '' until then).
  useEffect(() => {
    if (itemRef.current === null && draftRef.current.outletId === '' && defaultOutletId !== '') {
      setDraft(current => (current.outletId === '' ? { ...current, outletId: defaultOutletId } : current))
    }
  }, [defaultOutletId])

  const save = useCallback(async (): Promise<boolean> => {
    clearTimer()
    // A save already in flight (an autosave): wait for it, then save only what changed since.
    if (inflight.current) await inflight.current
    const current = itemRef.current
    // Only a draft or scheduled item is saved in place. A published item changes through the Revise
    // dialog, a retracted one only by restore: neither has anything to save here.
    if (current !== null && current.status !== 'draft' && current.status !== 'scheduled') return true
    if (current === null && !isCreatable(draftRef.current)) {
      setSaveState('error')
      setValidation({ messages: ['Choose an outlet and enter a headline before saving.'] })
      return false
    }
    // Nothing new since the last successful save: no empty revision (the server logs every edit).
    if (current !== null && changeCount.current === lastSaved.current) return true
    const run = async (): Promise<boolean> => {
      setSaveState('saving')
      setValidation(NO_MESSAGES)
      const startedAt = changeCount.current
      const body = draftRef.current
      try {
        const saved = current === null
          ? await actions.create(body)
          : await actions.update(current.id, { ...body, version: current.version })
        setItem(saved)
        itemRef.current = saved
        // Keep whatever was typed meanwhile; only the concurrency token advances.
        setDraft(latest => ({ ...latest, version: saved.version }))
        draftRef.current = { ...draftRef.current, version: saved.version }
        lastSaved.current = startedAt
        setSaveState(changeCount.current === startedAt ? 'saved' : 'dirty')
        return true
      } catch (error) {
        if (error instanceof ContentApiError && error.kind === 'conflict') {
          setConflict({ messages: errorMessages(error), current: error.current })
          setSaveState('conflict')
        } else {
          setValidation({ messages: errorMessages(error) })
          setSaveState('error')
        }
        return false
      }
    }
    const pending = run()
    inflight.current = pending
    try {
      return await pending
    } finally {
      inflight.current = null
    }
  }, [actions, clearTimer])

  // Autosave: debounce after the last change, only while dirty, never in conflict, never in revise.
  useEffect(() => {
    if (saveState !== 'dirty') return undefined
    if (mode === 'revise') return undefined
    if (mode === 'create' && !isCreatable(draft)) return undefined
    clearTimer()
    timer.current = setTimeout(() => { void save() }, AUTOSAVE_DELAY_MS)
    return clearTimer
  }, [draft, saveState, mode, save, clearTimer])

  const change = useCallback((patch: Partial<Omit<ContentWriteRequest, 'kind' | 'version'>>): void => {
    changeCount.current += 1
    setDraft(currentDraft => ({ ...currentDraft, ...patch }))
    setSaveState(state => (state === 'conflict' ? state : 'dirty'))
  }, [])

  const adopt = useCallback((next: ChannelContentStaffDto): void => {
    clearTimer()
    setItem(next)
    itemRef.current = next
    const fresh = toWriteRequest(next)
    setDraft(fresh)
    draftRef.current = fresh
    changeCount.current += 1
    lastSaved.current = changeCount.current
    setConflict(null)
    setValidation(NO_MESSAGES)
    setSaveState('saved')
  }, [clearTimer])

  const reload = useCallback(async (): Promise<void> => {
    const known = conflict?.current ?? null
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
  }, [actions, adopt, conflict?.current])

  const reportConflict = useCallback((current: ChannelContentStaffDto | null, messages: readonly string[]): void => {
    setConflict({ messages, current })
    setSaveState('conflict')
  }, [])

  return useMemo(
    () => ({ mode, draft, item, saveState, validation, conflict, change, save, reload, adopt, reportConflict }),
    [mode, draft, item, saveState, validation, conflict, change, save, reload, adopt, reportConflict],
  )
}
