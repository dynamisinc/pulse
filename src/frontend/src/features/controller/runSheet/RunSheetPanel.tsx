/**
 * features/controller/runSheet/RunSheetPanel.tsx
 * ---------------------------------------------------------------------------
 * THE RUN SHEET — the controller console's view of the server-side inject queue
 * (inject-queue story 07, issue #453; backend = story 06). STAFF world: dense,
 * dark COBRA operator chrome (`consoleChrome` tokens), COBRA buttons/fields,
 * FontAwesome icons, MUI 9 `sx`-only. It renders NO participant component and
 * carries NO participant skin — it must never be confusable with a participant view.
 *
 * THE FROZEN MOUNT SEAM. `RunSheetPanel` takes NO props (it is self-contained: it
 * reads the exercise scope, personas and the queue itself). It replaces demo-polish
 * C3's browser-only run sheet and keeps C3's seam name, so the orchestrator mounts
 * `<RunSheetPanel />` in `ControllerConsole`'s `runSheetSlot` unchanged. It needs an
 * `ExerciseContextProvider` and a React Query provider above it (the console route
 * has both).
 *
 * WHAT IT DOES (the ACs of story 07)
 *   - LIST: every item in `order` — T+N, a status chip (icon + text, never colour
 *     alone), title, first persona (+N for a burst), assignee, fired scenario time
 *     (with wall clock as a staff-only secondary), a failed item's server reason.
 *   - MINE / ALL + open/fired/all: filters, not locks (IQ-3). Remembered per exercise
 *     in `localStorage` (try/catch), default All.
 *   - AUTHOR LIVE: Add / Edit open an INLINE editor (`InjectItemEditor`), not a modal.
 *     Fired, firing and skipped items open read-only.
 *   - FIRE ON CUE: Fire / Fire next / Hold / Release / Skip / Unskip / Retry / Delete
 *     (inline confirm). NO confirmation dialog on Fire (CTL-034); it is disabled while
 *     in flight, so a double press fires once. Fire next = the first PENDING item in
 *     the CURRENT filter (held items are passed over). A 409 from a concurrent fire
 *     reads "Already fired by {name}". Under FREEZE Fire/Retry are disabled with the
 *     reason "World frozen"; under PAUSE INJECTS a banner says bursts are suspended
 *     and manual fire still works (IQ-5).
 *   - RESERVE (#681): back-pocket items sit in their own section under the timeline. They are
 *     never "next" and never counted as due; Fire asks first; "To Reserve" / "To timeline"
 *     moves one.
 *   - KEYBOARD: ↑/↓ select, F fire, N fire next, H hold/release, S skip/unskip, E edit,
 *     A add — IGNORED while focus is in an input/textarea/select/contenteditable, and
 *     while the editor is open; auto-repeat is ignored so holding N can never march
 *     through the script. Every action is also a named button. A visible "Keyboard"
 *     help lists them.
 *   - LIVE SYNC: `useInjectQueue` polls every ~3 s and re-reads right after this
 *     console's own action, so another controller's fire/hold/skip/edit appears within
 *     seconds and a burst's "firing n/m" advances live. Status changes are announced
 *     through a polite live region (`useStatusAnnouncer`).
 *
 * WHAT IT NEVER DOES. No `exerciseId` in any request (the server scopes — COR-001);
 * no telemetry for queue actions (the server emits the one `inject_action` event, so
 * there is no double count — IQ-8); no wall-clock "in fiction" time (the fired time
 * is scenario time, formatted in the exercise time zone); no raw HTML (React text).
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from 'react'
import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faBolt,
  faBoxOpen,
  faCircleInfo,
  faFileExcel,
  faKeyboard,
  faPause,
  faPlus,
  faRotateRight,
  faSnowflake,
  faTriangleExclamation,
  faXmark,
} from '@fortawesome/free-solid-svg-icons'
import { useExerciseContext } from '@/core/exerciseContext'
import { useStaffPersonas } from '@/features/personas'
import { consoleChrome as chrome } from '../consoleChrome'
import { darkChromeFocusScope } from '@/theme/focusRing'
import { RunSheetButton } from './RunSheetButtons'
import { COARSE_GAP_SX } from '../consoleTouch'
import { RunSheetRow } from './RunSheetRow'
import { InjectItemEditor, type EditorMode, type EditorSubmitResult } from './InjectItemEditor'
import { FireReserveDialog } from './FireReserveDialog'
import { KeyboardHelp } from './KeyboardHelp'
import { CadenceLinkButton } from './cadenceLink/CadenceLinkButton'
import { RunSheetImportDialog } from './import/RunSheetImportDialog'
import {
  InjectConflictError,
  InjectNotFoundError,
  InjectRateLimitedError,
  InjectValidationError,
} from './injectErrors'
import { describeActionError, MESSAGES, type InjectAction } from './injectMessages'
import {
  canDelete,
  canFire,
  canHoldItem,
  canMarkFired,
  canMoveReserve,
  canRelease,
  canRetry,
  canSkip,
  canUnskip,
  filterItems,
  firstPending,
  isEditable,
  isReserveItem,
  type RunSheetFilters,
} from './injectRules'
import { useInjectAssignees } from './useInjectAssignees'
import { CREATE_LOCK, useInjectQueue, type ActionOutcome } from './useInjectQueue'
import { usePublishPaneBadge } from '../console/paneBadges'
import { useRunSheetFilters } from './useRunSheetFilters'
import { useStatusAnnouncer } from './useStatusAnnouncer'
import type { InjectItemDto, InjectItemWrite } from './types'
import { useCanControl, useCanEditContent } from '../access'

/** The panel. No props: the frozen seam name (see the module header). */
export function RunSheetPanel() {
  const { exerciseId } = useExerciseContext()
  // Keyed by exercise: a re-scope remounts the panel, so selection, an open editor and
  // the remembered filters can never carry one exercise's state into another (COR-001).
  return <RunSheetPanelBody key={exerciseId} exerciseId={exerciseId} />
}

export default RunSheetPanel

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

type EditorState =
  | { readonly mode: 'create'; readonly key: number }
  | {
    readonly mode: 'edit' | 'view'
    readonly itemId: string
    readonly base: InjectItemDto
    readonly key: number
  }

/** True when the key event came from a control the user is typing in. */
function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (target.isContentEditable) return true
  return target.closest('[contenteditable=""], [contenteditable="true"]') !== null
}

const LIST_SX = { m: 0, p: 0, display: 'flex', flexDirection: 'column', gap: 1.25 } as const

const byOrder = (a: InjectItemDto, b: InjectItemDto): number => a.order - b.order

const NOTHING_NEXT = 'Nothing pending on the timeline in this view.'

function omitKey(record: Readonly<Record<string, string>>, key: string): Record<string, string> {
  const { [key]: _omitted, ...rest } = record
  return rest
}

interface SegmentOption<T extends string> {
  readonly value: T
  readonly label: string
  /** Why this option is unavailable now (shown disabled, the reason as its tooltip). */
  readonly unavailableReason?: string
}

interface SegmentedProps<T extends string> {
  readonly label: string
  readonly value: T
  readonly options: readonly SegmentOption<T>[]
  readonly onChange: (value: T) => void
  /** The group element (to focus its pressed option from outside). */
  readonly groupRef?: Ref<HTMLDivElement>
}

/** A small toggle group: each option is a COBRA button with `aria-pressed` + a check when on. */
function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  groupRef,
}: SegmentedProps<T>) {
  return (
    <Box
      ref={groupRef}
      role="group"
      aria-label={label}
      sx={{ display: 'inline-flex', gap: 0.5, alignItems: 'center', ...COARSE_GAP_SX }}
    >
      {options.map(option => (
        <RunSheetButton
          key={option.value}
          label={option.label}
          ariaLabel={`${label}: ${option.label}`}
          pressed={option.value === value}
          disabled={option.unavailableReason !== undefined}
          title={option.unavailableReason}
          testId={`filter-${option.value}`}
          onClick={() => onChange(option.value)}
        />
      ))}
    </Box>
  )
}

function Banner({
  icon,
  children,
  testId,
  live,
}: {
  readonly icon: typeof faPause
  readonly children: ReactNode
  readonly testId: string
  readonly live?: boolean
}) {
  return (
    <Box
      data-testid={testId}
      role={live ? 'status' : undefined}
      sx={{
        display: 'flex',
        alignItems: 'center',
        gap: 1,
        px: 1.25,
        py: 0.75,
        fontSize: 12,
        color: chrome.ink,
        border: `1px solid ${chrome.amber}`,
        borderRadius: '6px',
      }}
    >
      <FontAwesomeIcon icon={icon} color={chrome.amber} aria-hidden="true" />
      <Box sx={{ minWidth: 0, flex: 1 }}>{children}</Box>
    </Box>
  )
}

function RunSheetPanelBody({ exerciseId }: { readonly exerciseId: string }) {
  // Story 11 (DF-14): a non-controller reads the sheet; Fire next / Add / Import, every row write
  // and every write shortcut are absent, and an item opens read-only.
  const canControl = useCanControl()
  // Story 17: inject create / update / delete / reorder / import are planner or controller.
  const canEdit = useCanEditContent()
  const { timeZone } = useExerciseContext()
  const queue = useInjectQueue()
  const {
    me,
    assignees,
    nameOf,
    isLoading: identityLoading,
    isError: rosterError,
    refetch: refetchRoster,
  } = useInjectAssignees()
  // INCLUDING archived personas (persona-management 01, #53): this is a LOOKUP (who authored a
  // row, the editor's current value), so an archived persona must still resolve. The editor's
  // select hides archived ones from the choices it OFFERS (`InjectPostEditor`).
  const { personas, error: personasError } = useStaffPersonas(true)
  const [filters, updateFilters] = useRunSheetFilters(exerciseId)
  // WHO AM I is unknown until the roster read lands. If it FAILED, "Mine" cannot be evaluated: a
  // remembered "Mine" would filter out every row and the sheet would claim nothing matches. So
  // while the roster is unavailable the view falls back to ALL (with a visible note and "Mine"
  // shown unavailable); the remembered choice is untouched and applies again once it loads.
  const rosterUnavailable = rosterError && me === undefined
  const scope: RunSheetFilters['scope'] = rosterUnavailable ? 'all' : filters.scope
  // Still loading and the choice is "Mine": say so, not the "nothing matches" of an empty list.
  const identityPending = scope === 'mine' && me === undefined && identityLoading

  const reasonId = useId()
  const helpId = useId()
  const reserveHeadingId = useId()

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [editor, setEditor] = useState<EditorState | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  // Calm per-row guidance (a rate-limited fire / retry / release), by item id.
  const [rowNotes, setRowNotes] = useState<Readonly<Record<string, string>>>({})
  // #681: the Reserve item waiting for "Fire this one?". Firing one always asks first.
  const [confirmFireId, setConfirmFireId] = useState<string | null>(null)
  const reserveHeadingRef = useRef<HTMLHeadingElement>(null)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  // The editor and the list share one scroller. Without this, Edit on a row far down the list
  // opened the editor halfway through its form, and closing it landed at the top of the list.
  const workAreaRef = useRef<HTMLDivElement>(null)
  const listScrollTop = useRef(0)
  const openEditorKey = editor?.key
  useLayoutEffect(() => {
    const area = workAreaRef.current
    if (area) area.scrollTop = openEditorKey === undefined ? listScrollTop.current : 0
  }, [openEditorKey])
  const [helpOpen, setHelpOpen] = useState(false)
  // Demo-feedback story 10: the "Import from Excel" dialog (mounted only while open, so it
  // starts fresh every time). Imported items appear on the queue's next 3 s poll.
  const [importOpen, setImportOpen] = useState(false)
  const editorKey = useRef(0)
  // The latest polled items, for decisions made AFTER an await (a render closure would be stale).
  const latestItems = useRef<readonly InjectItemDto[]>([])
  const rowRefs = useRef(new Map<string, HTMLLIElement>())
  // DF-36: where focus goes once a "Mark fired" settles AND the list it changed has committed (the
  // marked row may have left the current filter). `focusRequest` re-runs the effect that reads it.
  const pendingMarkFocus = useRef<{ readonly id: string; readonly index: number } | null>(null)
  const [focusRequest, setFocusRequest] = useState(0)
  const statusFilterRef = useRef<HTMLDivElement>(null)

  const { items, pauseTier } = queue
  // Tablet pane-switcher badge "N due" (mobile-tablet story 12): timeline items still waiting
  // to be fired. An unused Reserve item is not due (#681).
  usePublishPaneBadge('runSheet', items.filter(item => item.status === 'pending' && !isReserveItem(item)).length)
  const frozen = pauseTier === 'freeze'
  const injectsPaused = pauseTier === 'injects'
  const fireDisabledReason = frozen ? MESSAGES.worldFrozen : undefined

  const personasById = useMemo(() => new Map(personas.map(p => [p.id, p])), [personas])
  const personaOf = useCallback((id: string) => personasById.get(id), [personasById])
  const staffName = useCallback((id: string | undefined) => nameOf(id), [nameOf])

  const statusFilter = filters.status
  // The timeline first, then Reserve (#681): `visible` is the order on screen, so ↑ / ↓ follow it.
  const { timeline, reserve, visible } = useMemo(() => {
    const shown = filterItems(items, { scope, status: statusFilter }, me)
    const timeline = shown.filter(item => !isReserveItem(item))
    const reserve = shown.filter(isReserveItem)
    return { timeline, reserve, visible: [...timeline, ...reserve] }
  }, [items, scope, statusFilter, me])
  const reserveReady = reserve.filter(item => item.status === 'pending' || item.status === 'held').length
  const nextPending = firstPending(timeline)
  const selected = visible.find(item => item.id === selectedId)

  const announcement = useStatusAnnouncer(items, !queue.isLoading && !queue.isError)

  // ----- editor derivation -------------------------------------------------

  const liveEditing =
    editor && editor.mode !== 'create'
      ? items.find(item => item.id === editor.itemId)
      : undefined
  // Someone fired/skipped the item while it was open for edit: it is now read-only.
  const editorMode: EditorMode | undefined = !editor
    ? undefined
    : editor.mode === 'edit' && liveEditing && !isEditable(liveEditing.status)
      ? 'view'
      : editor.mode
  // A read-only view follows the LIVE polled item (so a burst's "Firing n/m" keeps advancing); an
  // edit form keeps the snapshot it was seeded from, so the controller's typing is never reset.
  const editorSnapshot =
    editor && editor.mode !== 'create'
      ? editorMode === 'view' && liveEditing
        ? liveEditing
        : editor.base
      : undefined

  useEffect(() => {
    latestItems.current = items
  }, [items])

  // The item being edited was deleted by another controller: close the editor, say so.
  useEffect(() => {
    if (!editor || editor.mode === 'create' || queue.isLoading) return
    if (!items.some(item => item.id === editor.itemId)) {
      setEditor(null)
      setNotice(MESSAGES.notFound)
    }
  }, [editor, items, queue.isLoading])

  // ----- actions -----------------------------------------------------------

  /**
   * Turns an action's outcome into the right message. A RATE-LIMITED reply (429 on fire / retry /
   * release) is calm, per-row guidance — "Too many fires in a few seconds. Try again in a moment."
   * — shown on THAT row; nothing is marked failed and the row's lock is already released. Every
   * other failure stays a panel notice.
   */
  const report = useCallback(
    (action: InjectAction, outcome: ActionOutcome<unknown>, itemId?: string): void => {
      if (outcome.status === 'ok') {
        setNotice(null)
        if (itemId) setRowNotes(notes => omitKey(notes, itemId))
        return
      }
      if (outcome.status !== 'error') return
      if (outcome.error instanceof InjectRateLimitedError && itemId) {
        const note = describeActionError(action, outcome.error, staffName)
        setRowNotes(notes => ({ ...notes, [itemId]: note }))
        return
      }
      setNotice(describeActionError(action, outcome.error, staffName))
    },
    [staffName],
  )

  const fireItem = (item: InjectItemDto): void => {
    if (item.status === 'held') {
      setNotice(MESSAGES.heldFireHint)
      return
    }
    if (!canFire(item.status)) return
    if (frozen) {
      setNotice(`Fire is unavailable: ${MESSAGES.worldFrozen}`)
      return
    }
    if (isReserveItem(item)) {
      setConfirmFireId(item.id)
      return
    }
    void queue.fire(item.id).then(outcome => report('fire', outcome, item.id))
  }

  /** The confirmed fire of a Reserve item (#681): the same call as any other fire. */
  const fireReserve = (id: string): void => {
    const index = Math.max(0, visible.findIndex(candidate => candidate.id === id))
    setConfirmFireId(null)
    void queue.fire(id).then(outcome => {
      report('fire', outcome, id)
      restoreFocus(id, index)
    })
  }

  /** #681: to Reserve or back. The row changes list, so focus follows it. */
  const moveReserve = (item: InjectItemDto): void => {
    if (!canMoveReserve(item)) return
    const toReserve = !isReserveItem(item)
    const index = Math.max(0, visible.findIndex(candidate => candidate.id === item.id))
    void queue.setReserve(item.id, toReserve, item.version).then(outcome => {
      report('move', outcome, item.id)
      if (outcome.status === 'ok') {
        setNotice(`"${item.title}" moved to ${toReserve ? 'Reserve' : 'the timeline'}.`)
      }
      restoreFocus(item.id, index)
    })
  }

  const fireNext = (): void => {
    if (frozen) {
      setNotice(`Fire is unavailable: ${MESSAGES.worldFrozen}`)
      return
    }
    if (!nextPending) {
      setNotice(NOTHING_NEXT)
      return
    }
    setSelectedId(nextPending.id)
    const target = nextPending.id
    void queue.fire(target).then(outcome => report('fire', outcome, target))
  }

  const retryItem = (item: InjectItemDto): void => {
    if (!canRetry(item.status)) return
    if (frozen) {
      setNotice(`Retry is unavailable: ${MESSAGES.worldFrozen}`)
      return
    }
    void queue.retry(item.id).then(outcome => report('retry', outcome, item.id))
  }

  const toggleHold = (item: InjectItemDto): void => {
    if (canRelease(item.status)) {
      void queue.release(item.id).then(outcome => report('release', outcome, item.id))
    } else if (canHoldItem(item)) {
      void queue.hold(item.id).then(outcome => report('hold', outcome, item.id))
    }
  }

  const toggleSkip = (item: InjectItemDto): void => {
    if (canUnskip(item.status)) {
      void queue.unskip(item.id).then(outcome => report('unskip', outcome, item.id))
    } else if (canSkip(item.status)) {
      void queue.skip(item.id).then(outcome => report('skip', outcome, item.id))
    }
  }

  const openEditor = (item: InjectItemDto): void => {
    setConfirmDeleteId(null)
    setEditor({
      mode: canEdit && isEditable(item.status) ? 'edit' : 'view',
      itemId: item.id,
      base: item,
      key: ++editorKey.current,
    })
  }

  const openCreate = (): void => {
    setConfirmDeleteId(null)
    setEditor({ mode: 'create', key: ++editorKey.current })
  }

  const confirmDelete = (item: InjectItemDto): void => {
    if (!canDelete(item.status)) return
    setConfirmDeleteId(null)
    void queue.remove(item.id, item.version).then(outcome => report('delete', outcome))
  }

  const moveItem = (item: InjectItemDto, delta: -1 | 1): void => {
    // Within its own list: the arrows never carry a row between the timeline and Reserve.
    const section = isReserveItem(item) ? reserve : timeline
    const index = section.findIndex(candidate => candidate.id === item.id)
    const neighbour = section[index + delta]
    if (index === -1 || !neighbour) return
    // Swap the two rows' places in the FULL order (hidden rows stay where they are).
    const ids = [...items].sort(byOrder).map(candidate => candidate.id)
    const a = ids.indexOf(item.id)
    const b = ids.indexOf(neighbour.id)
    ids[a] = neighbour.id
    ids[b] = item.id
    void queue.reorder(ids).then(outcome => report('reorder', outcome))
  }

  /** Saves the editor: create, or update at the version the form was opened/reloaded at. */
  const submitEditor = async (write: InjectItemWrite): Promise<EditorSubmitResult> => {
    if (!editor) return { ok: false }
    const outcome =
      editor.mode === 'create'
        ? await queue.create(write)
        : await queue.update(editor.itemId, write, editor.base.version)

    if (outcome.status === 'busy') return { ok: false }
    if (outcome.status === 'ok') {
      setNotice(null)
      setSelectedId(outcome.value.id)
      setEditor(null)
      return { ok: true }
    }

    const error = outcome.error
    if (error instanceof InjectValidationError) {
      return { ok: false, form: error.detail || undefined, fields: error.fieldErrors }
    }
    if (error instanceof InjectConflictError && editor.mode !== 'create') {
      // The server's current copy: the 409's own `item`, else the polled one (a 409 without an
      // item must not leave us retrying a dead version forever).
      const known =
        error.item ?? latestItems.current.find(candidate => candidate.id === editor.itemId)

      // The version did NOT move: nobody changed the item, the server refused THIS EDIT (an edit
      // that would rewrite a published post, a kind change after release, a post being published
      // right now...). Say why on the form and KEEP the draft: reloading would throw the work away.
      if (known && known.version === editor.base.version) {
        return { ok: false, form: error.detail || 'The server refused this edit.' }
      }

      // The version moved (stale save, or the item stopped being editable): reload the fresh copy.
      setNotice(MESSAGES.changedByOthers)
      if (known) {
        setEditor({
          mode: isEditable(known.status) ? 'edit' : 'view',
          itemId: known.id,
          base: known,
          key: ++editorKey.current,
        })
      }
      return { ok: false }
    }
    if (error instanceof InjectNotFoundError) {
      setNotice(MESSAGES.notFound)
      setEditor(null)
      return { ok: false }
    }
    return { ok: false, form: describeActionError('save', error, staffName) }
  }

  // ----- keyboard ----------------------------------------------------------

  const focusRow = (id: string): void => {
    setSelectedId(id)
    rowRefs.current.get(id)?.focus()
  }

  /** Asks for focus on `id` (or on what took its place) once the updated list has committed. */
  const restoreFocus = (id: string, index: number): void => {
    pendingMarkFocus.current = { id, index }
    setFocusRequest(n => n + 1)
  }

  // DF-36: fired without posting (the row asked to confirm). Allowed under FREEZE: nothing is
  // published. Once it settles, focus is restored by the effect below, AFTER the updated list
  // commits: the marked row may be gone (e.g. under the Open filter), and its "Mark fired" button
  // is gone either way, so a keyboard user must never be left with focus nowhere.
  const markFired = (item: InjectItemDto): void => {
    if (!canMarkFired(item.status)) return
    const index = Math.max(0, visible.findIndex(candidate => candidate.id === item.id))
    void queue.markFired(item.id, item.version).then(outcome => {
      report('mark fired', outcome, item.id)
      restoreFocus(item.id, index)
    })
  }

  // Runs once the list that reflects the mark has committed: the marked row if it is still shown,
  // else the row that took its place (or the new last row), else, with nothing left in view, the
  // current Status filter button (a stable toolbar control, and the reason the row left).
  useEffect(() => {
    const target = pendingMarkFocus.current
    if (focusRequest === 0 || !target) return
    pendingMarkFocus.current = null
    const row =
      visible.find(candidate => candidate.id === target.id) ??
      visible[Math.min(target.index, visible.length - 1)]
    if (row) {
      setSelectedId(row.id)
      rowRefs.current.get(row.id)?.focus()
      return
    }
    statusFilterRef.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus()
  }, [focusRequest, visible])

  const moveSelection = (delta: 1 | -1): void => {
    if (visible.length === 0) return
    const index = selected ? visible.findIndex(item => item.id === selected.id) : -1
    const nextIndex =
      index === -1
        ? delta === 1 ? 0 : visible.length - 1
        : Math.min(visible.length - 1, Math.max(0, index + delta))
    const next = visible[nextIndex]
    if (next) focusRow(next.id)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    // The editor owns the keyboard while it is open (its own Esc / Ctrl+Enter).
    if (editor) return
    if (event.metaKey || event.ctrlKey || event.altKey) return
    // Typing in a field must never trigger an action.
    if (isTypingTarget(event.target)) return

    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      moveSelection(event.key === 'ArrowDown' ? 1 : -1)
      return
    }

    // Auto-repeat must never repeat an ACTION (holding N would march through the script).
    if (event.repeat || event.key.length !== 1) return

    const key = event.key.toLowerCase()
    if (!canControl && key !== 'e') return
    if (key === 'n') {
      event.preventDefault()
      fireNext()
    } else if (key === 'a') {
      event.preventDefault()
      openCreate()
    } else if (selected) {
      if (key === 'f') {
        event.preventDefault()
        fireItem(selected)
      } else if (key === 'h') {
        event.preventDefault()
        toggleHold(selected)
      } else if (key === 's') {
        event.preventDefault()
        toggleSkip(selected)
      } else if (key === 'e') {
        event.preventDefault()
        openEditor(selected)
      }
    }
  }

  // ----- render ------------------------------------------------------------

  const setFilters = (patch: Partial<RunSheetFilters>): void => {
    updateFilters(patch)
    setNotice(null)
  }

  const editorBusy =
    queue.busyIds.has(CREATE_LOCK) ||
    (editor !== null && editor.mode !== 'create' && queue.busyIds.has(editor.itemId))
  const total = items.length
  const filteredOut = total > 0 && visible.length === 0
  const confirmFire = items.find(item => item.id === confirmFireId)

  /** One row, at `index` of `count` in its own list (the timeline or Reserve). */
  const renderRow = (item: InjectItemDto, index: number, count: number): ReactNode => (
    <RunSheetRow
      key={item.id}
      item={item}
      selected={selected?.id === item.id}
      tabStop={(selected ?? visible[0])?.id === item.id}
      busy={queue.busyIds.has(item.id)}
      fireDisabledReason={fireDisabledReason}
      fireReasonId={reasonId}
      isMine={me !== undefined && item.assigneeId === me}
      personaOf={personaOf}
      nameOf={staffName}
      timeZone={timeZone}
      canMoveUp={index > 0}
      canMoveDown={index < count - 1}
      confirmingDelete={confirmDeleteId === item.id}
      rowNote={rowNotes[item.id]}
      onDismissRowNote={() => setRowNotes(notes => omitKey(notes, item.id))}
      onSelect={() => setSelectedId(item.id)}
      onFire={() => fireItem(item)}
      onHold={() => toggleHold(item)}
      onRelease={() => toggleHold(item)}
      onSkip={() => toggleSkip(item)}
      onUnskip={() => toggleSkip(item)}
      onRetry={() => retryItem(item)}
      onMarkFired={() => markFired(item)}
      onMoveReserve={() => moveReserve(item)}
      onOpen={() => openEditor(item)}
      onRequestDelete={() => setConfirmDeleteId(item.id)}
      onConfirmDelete={() => confirmDelete(item)}
      onCancelDelete={() => setConfirmDeleteId(null)}
      onMoveUp={() => moveItem(item, -1)}
      onMoveDown={() => moveItem(item, 1)}
      rowRef={element => {
        if (element) rowRefs.current.set(item.id, element)
        else rowRefs.current.delete(item.id)
      }}
    />
  )

  return (
    <Box
      component="section"
      role="region"
      aria-label="Run sheet"
      id="run-sheet"
      data-testid="run-sheet-panel"
      onKeyDown={onKeyDown}
      sx={{
        display: 'flex',
        flexDirection: 'column',
        // Fills its console slot (a flex column) and scrolls INSIDE its own list area.
        flex: 1,
        height: '100%',
        minHeight: 0,
        bgcolor: chrome.panel,
        ...darkChromeFocusScope,
        color: chrome.ink,
        fontFamily: "'Figtree', system-ui, sans-serif",
      }}
    >
      {/* Header + toolbar */}
      <Box sx={{ px: 1.75, py: 1.5, borderBottom: `1px solid ${chrome.line}`, flex: 'none' }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <Box component="h2" sx={{ m: 0, fontSize: 11, fontWeight: 800, letterSpacing: '0.12em' }}>
            RUN SHEET
          </Box>
          <Box
            component="span"
            data-testid="run-sheet-count"
            sx={{ fontSize: 11.5, color: chrome.inkMuted }}
          >
            {total === 0 ? 'no items' : `${visible.length} of ${total} shown`}
          </Box>
          <Box sx={{ flex: 1 }} />
          <RunSheetButton
            icon={faKeyboard}
            label="Keyboard"
            ariaLabel="Keyboard shortcuts"
            pressed={helpOpen}
            testId="keyboard-toggle"
            onClick={() => setHelpOpen(open => !open)}
          />
        </Box>

        <Box sx={{ mt: 1, display: 'flex', flexWrap: 'wrap', gap: 1.5, alignItems: 'center' }}>
          <Segmented<RunSheetFilters['scope']>
            label="Assigned to"
            value={scope}
            options={[
              {
                value: 'mine',
                label: 'Mine',
                unavailableReason: rosterUnavailable
                  ? "Unavailable: the staff roster didn't load"
                  : undefined,
              },
              { value: 'all', label: 'All' },
            ]}
            onChange={scope => setFilters({ scope })}
          />
          <Segmented<RunSheetFilters['status']>
            label="Status"
            groupRef={statusFilterRef}
            value={filters.status}
            options={[
              { value: 'open', label: 'Open' },
              { value: 'fired', label: 'Fired' },
              { value: 'all', label: 'All' },
            ]}
            onChange={status => setFilters({ status })}
          />
        </Box>

        <Box sx={{ mt: 1, display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center', ...COARSE_GAP_SX }}>
          {canControl && (
            <RunSheetButton
              kind="primary"
              icon={faBolt}
              label="Fire next"
              ariaLabel="Fire next pending item"
              disabled={frozen || !nextPending}
              title={frozen ? MESSAGES.worldFrozen : !nextPending ? NOTHING_NEXT : undefined}
              describedBy={frozen ? reasonId : undefined}
              testId="fire-next"
              onClick={fireNext}
            />
          )}
          {canEdit && <>
            <RunSheetButton
              icon={faPlus}
              label="Add"
              ariaLabel="Add item"
              testId="add-item"
              onClick={openCreate}
            />
            <RunSheetButton
              icon={faFileExcel}
              label="Import from Excel"
              ariaLabel="Import from Excel"
              testId="import-from-excel"
              onClick={() => setImportOpen(true)}
            />
          </>}
          {canControl && <CadenceLinkButton />}
          {reserve.length > 0 && editor === null ? (
            <RunSheetButton
              icon={faBoxOpen}
              label={`Reserve (${reserveReady})`}
              ariaLabel={`Go to Reserve (${reserveReady} not fired)`}
              testId="go-to-reserve"
              onClick={() => {
                reserveHeadingRef.current?.scrollIntoView?.({ block: 'start' })
                reserveHeadingRef.current?.focus({ preventScroll: true })
              }}
            />
          ) : null}
          {nextPending ? (
            <Box
              component="span"
              data-testid="next-target"
              sx={{ fontSize: 11.5, color: chrome.inkMuted, minWidth: 0, overflowWrap: 'anywhere' }}
            >
              {`Next: ${nextPending.title}`}
            </Box>
          ) : null}
        </Box>
      </Box>

      {/* Banners */}
      <Box sx={{ px: 1.75, pt: 1, display: 'flex', flexDirection: 'column', gap: 1, flex: 'none' }}>
        {frozen ? (
          <Banner icon={faSnowflake} testId="banner-frozen" live>
            <span id={reasonId}>{MESSAGES.worldFrozen}</span>
            <span>{' — Fire and Retry are disabled until the world resumes.'}</span>
          </Banner>
        ) : null}
        {injectsPaused ? (
          <Banner icon={faPause} testId="banner-injects-paused" live>
            <span>{MESSAGES.injectsPaused}</span>
          </Banner>
        ) : null}
        {queue.droppedItemIds.length > 0 ? (
          <Banner icon={faTriangleExclamation} testId="banner-dropped" live>
            {`${queue.droppedItemIds.length} item${queue.droppedItemIds.length === 1 ? '' : 's'} couldn't be displayed (malformed data)`}
          </Banner>
        ) : null}
        {rosterUnavailable ? (
          <Banner icon={faTriangleExclamation} testId="banner-roster-failed" live>
            <span>
              {filters.scope === 'mine'
                ? 'Couldn\'t load the staff roster, so "Mine" is unavailable: showing all items.'
                : "Couldn't load the staff roster: \"Mine\" and the assignee list are unavailable."}
            </span>{' '}
            <RunSheetButton
              icon={faRotateRight}
              label="Try now"
              ariaLabel="Try loading the staff roster now"
              testId="reload-roster"
              onClick={() => void refetchRoster()}
            />
          </Banner>
        ) : null}
        {queue.connectionLost ? (
          <Banner icon={faTriangleExclamation} testId="banner-connection" live>
            {MESSAGES.connectionLost}
          </Banner>
        ) : null}
        {queue.isError ? (
          <Banner icon={faTriangleExclamation} testId="banner-load-failed" live>
            <span>{MESSAGES.loadFailed}</span>{' '}
            <RunSheetButton
              icon={faRotateRight}
              label="Try now"
              ariaLabel="Try loading the run sheet now"
              testId="reload"
              onClick={() => void queue.refetch()}
            />
          </Banner>
        ) : null}
        {/* The notice region exists from first render so a screen reader announces changes. */}
        <Box
          role="status"
          aria-live="polite"
          data-testid="run-sheet-notice"
          sx={{
            display: notice ? 'flex' : 'none',
            alignItems: 'center',
            gap: 1,
            px: 1.25,
            py: 0.75,
            fontSize: 12.5,
            border: `1px solid ${chrome.blue}`,
            borderRadius: '6px',
          }}
        >
          <FontAwesomeIcon icon={faCircleInfo} color={chrome.blue} aria-hidden="true" />
          <Box component="span" sx={{ flex: 1, minWidth: 0 }}>{notice}</Box>
          <RunSheetButton
            icon={faXmark}
            label="Dismiss"
            ariaLabel="Dismiss message"
            testId="notice-dismiss"
            onClick={() => setNotice(null)}
          />
        </Box>
        {helpOpen ? <KeyboardHelp id={helpId} /> : null}
      </Box>

      {/* Work area: the editor replaces the list while it is open (inline, never a modal) */}
      <Box
        ref={workAreaRef}
        data-testid="run-sheet-work-area"
        onScroll={event => {
          if (editor === null) listScrollTop.current = event.currentTarget.scrollTop
        }}
        sx={{ flex: 1, minHeight: 0, overflowY: 'auto', p: 1.25 }}
      >
        {editor && editorMode ? (
          <InjectItemEditor
            key={`${editor.key}-${editorMode}`}
            mode={editorMode}
            item={editorSnapshot}
            liveItem={liveEditing}
            items={items}
            assignees={assignees}
            assigneesUnavailable={rosterUnavailable}
            me={me}
            personas={personas}
            personasUnavailable={personasError !== undefined}
            busy={editorBusy}
            onSubmit={submitEditor}
            onCancel={() => setEditor(null)}
          />
        ) : queue.isLoading ? (
          <Box data-testid="run-sheet-loading" sx={{ p: 2, fontSize: 12, color: chrome.inkMuted }}>
            Loading the run sheet…
          </Box>
        ) : total === 0 && !queue.isError && queue.droppedItemIds.length === 0 ? (
          <Box data-testid="run-sheet-empty" sx={{ p: 2, fontSize: 12.5, color: chrome.inkMuted }}>
            The run sheet is empty. Add a scripted post to get started.
          </Box>
        ) : identityPending ? (
          <Box data-testid="run-sheet-identity-loading" sx={{ p: 2, fontSize: 12.5, color: chrome.inkMuted }}>
            Loading your assignments…
          </Box>
        ) : filteredOut ? (
          <Box data-testid="run-sheet-filtered-empty" sx={{ p: 2, fontSize: 12.5, color: chrome.inkMuted }}>
            <span>Nothing matches this view. </span>
            <RunSheetButton
              icon={faRotateRight}
              label="Show everything"
              ariaLabel="Show everything: all items, all statuses"
              testId="show-all"
              onClick={() => setFilters({ scope: 'all', status: 'all' })}
            />
          </Box>
        ) : (
          <>
            {timeline.length > 0 ? (
              <Box component="ul" role="list" aria-label="Run sheet items" sx={LIST_SX}>
                {timeline.map((item, index) => renderRow(item, index, timeline.length))}
              </Box>
            ) : null}
            {reserve.length > 0 ? (
              <Box
                component="section"
                aria-labelledby={reserveHeadingId}
                data-testid="run-sheet-reserve"
                sx={timeline.length > 0
                  ? { mt: 2, pt: 1.5, borderTop: `2px solid ${chrome.line}` }
                  : undefined}
              >
                <Box
                  component="h3"
                  id={reserveHeadingId}
                  ref={reserveHeadingRef}
                  tabIndex={-1}
                  sx={{ m: 0, fontSize: 11, fontWeight: 800, letterSpacing: '0.12em' }}
                >
                  RESERVE
                </Box>
                <Box sx={{ mt: 0.5, mb: 1.25, fontSize: 11.5, color: chrome.inkMuted }}>
                  {MESSAGES.reserveNote}
                </Box>
                <Box component="ul" role="list" aria-label="Reserve items" sx={LIST_SX}>
                  {reserve.map((item, index) => renderRow(item, index, reserve.length))}
                </Box>
              </Box>
            ) : null}
          </>
        )}
      </Box>

      {/* Polite live region: status changes (this console's and everyone else's) */}
      <Box
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="run-sheet-announcer"
        sx={{
          px: 1.75,
          py: 0.75,
          borderTop: `1px solid ${chrome.line}`,
          fontSize: 11,
          color: chrome.inkMuted,
          minHeight: 24,
          flex: 'none',
        }}
      >
        {/* Keyed by the event id: a NEW node per announcement, so repeated words speak again. */}
        <span key={announcement.id}>{announcement.text}</span>
      </Box>

      {/* Story 10: the import dialog (portalled; it stops its own key presses from reaching
          the run sheet's keyboard shortcuts). */}
      {confirmFire ? (
        <FireReserveDialog
          title={confirmFire.title}
          disabledReason={fireDisabledReason}
          onCancel={() => setConfirmFireId(null)}
          onConfirm={() => fireReserve(confirmFire.id)}
        />
      ) : null}
      {importOpen ? (
        <RunSheetImportDialog
          onClose={() => setImportOpen(false)}
          assignees={assignees}
          me={me}
          onImported={() => {
            // #1112: a filter must never hide what was just imported.
            if (filters.scope === 'all' && filters.status === 'all') return
            setFilters({ scope: 'all', status: 'all' })
            setNotice('Now showing all items, so you can see the imported rows.')
          }}
        />
      ) : null}
    </Box>
  )
}
