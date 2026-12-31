/**
 * features/controller/content/ContentAuthoringShell.tsx
 * ---------------------------------------------------------------------------
 * THE SHELL of "Channel content" (channels-foundation story 17, #713; FC-8): one place to author,
 * schedule, publish, correct and retract channel content, with kind-specific editors plugged in
 * through `registerContentKindEditor` (`kindEditors.ts`). STAFF world: COBRA components,
 * FontAwesome, MUI 9 `sx`-only. The Wire Room's participant composer (E5) is NOT this surface.
 *
 *   list view     filters + rows (`ContentList`), POLLING for live sync; a "New" group with one
 *                 button per content kind (a kind with no editor shows a disabled "No editor for
 *                 this kind" row); a "Preview as participant" pane for any row. A kind whose
 *                 channel is switched out (#936, `core/config/offeredFeatures`) gets no button.
 *   editor view   `ContentEditorView`: the registered editor wrapped in autosave, version-conflict
 *                 handling, validation, publish / schedule / revise / retract / restore / delete.
 *
 * READ-ONLY (COR-015 parity). A non-controller (evaluator, planner: the server's writes are
 * controller-only) sees the list and the preview and NO mutating control: no New group, no Edit,
 * no editor at all (absent, not disabled). The gate is `useCanWriteChannelContent()`; it
 * hides controls and authorizes nothing, the server enforces every write.
 *
 * `initialPreviewId` opens a preview on arrival (the run sheet's Preview link: `?preview={id}`).
 * `initialItemId` (`?item={id}`) opens that item in its editor on arrival. It is read BY ID, not
 * from the filtered, capped list; a read-only role gets the preview instead, and an id the server
 * does not have in this exercise (404) shows "not found" and no content (XC-001).
 * `initialNewDraft` (`?new={kind}&at={ISO}`, `newDraftLink.ts`) opens a new draft of that kind
 * whose first Schedule offers `at`, and which starts on `zone` when the editor lists it. A
 * read-only role gets the list; a bad link gets the list and a note.
 * KEYBOARD. `N` moves focus to the first "New" button (hint shown); every control is a real button.
 * An outcome line (`role="status"`) says what the last action did, including any side effect that
 * failed without blocking a publish.
 */

import { useEffect, useMemo, useState, useSyncExternalStore, type KeyboardEvent } from 'react'
import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faEye, faKeyboard, faPlus } from '@fortawesome/free-solid-svg-icons'
import { CHANNEL_CONTENT_WRITERS, useCanWriteChannelContent } from '../access'
import { useStaffAlerts } from '../alerts/useStaffAlerts'
import { useInjectAssignees } from '../runSheet/useInjectAssignees'
import { ContentButton } from './ContentButton'
import { ContentEditorView } from './ContentEditorView'
import { ContentList } from './ContentList'
import { ContentPreviewPane } from './ContentPreviewPane'
import { KIND_LABELS, isContentKindOffered } from './contentVocabulary'
import type { NewDraftLink } from './newDraftLink'
import {
  contentKindEditorsVersion,
  hasContentKindEditor,
  subscribeContentKindEditors,
} from './kindEditors'
import { CONTENT_LIST_LIMIT } from './contentService'
import { useContentItem, useContentList, useContentOutlets } from './useContentData'
import { CONTENT_KINDS, type ChannelContentStaffDto, type ContentKind } from '@/features/channels/contract'
import { ContentApiError, EMPTY_FILTERS, type ContentListFilters } from './types'

export interface ContentAuthoringShellProps {
  /** Opens this item's participant preview on arrival (`?preview={id}` from the run sheet). */
  readonly initialPreviewId?: string | null
  /** Opens this item in its editor on arrival (`?item={id}`). */
  readonly initialItemId?: string | null
  /** Opens a new draft on arrival (`?new={kind}&at={ISO}&zone={slug}`); `?item=` wins over it. */
  readonly initialNewDraft?: NewDraftLink
}

type View =
  | { readonly name: 'list' }
  | {
    readonly name: 'editor'
    readonly kind: ContentKind
    readonly item: ChannelContentStaffDto | null
    /** New drafts from a `?new=` link only. */
    readonly firstScheduleTime?: string
    /** New drafts from a `?new=` link only. Untrusted (`newDraftLink.ts`). */
    readonly startingZone?: string
  }

const isNotFound = (error: unknown): boolean =>
  error instanceof ContentApiError && error.kind === 'notFound'

/** A 404 is final: say "not found" at once. Anything else gets the usual single retry. */
const retryLinkedRead = (failureCount: number, error: Error): boolean =>
  !isNotFound(error) && failureCount < 1

const KEY_SX = { fontSize: 11, border: '1px solid', borderColor: 'divider', borderRadius: '4px', px: 0.75 } as const

export function ContentAuthoringShell({
  initialPreviewId = null,
  initialItemId = null,
  initialNewDraft = null,
}: ContentAuthoringShellProps) {
  const canControl = useCanWriteChannelContent()
  const [filters, setFilters] = useState<ContentListFilters>(EMPTY_FILTERS)
  const [view, setView] = useState<View>(() => (
    canControl && !initialItemId && initialNewDraft !== null && initialNewDraft !== 'invalid'
      ? {
        name: 'editor',
        kind: initialNewDraft.kind,
        item: null,
        firstScheduleTime: initialNewDraft.at,
        startingZone: initialNewDraft.zone,
      }
      : { name: 'list' }
  ))
  const [previewId, setPreviewId] = useState<string | null>(initialPreviewId)
  const [notice, setNotice] = useState(() => (
    canControl && initialNewDraft === 'invalid'
      ? 'That new item link could not be used. Choose a New button instead.'
      : ''
  ))
  // The `?item=` id still to be opened; cleared once opened, or once the user opens something else.
  const [linkedId, setLinkedId] = useState<string | null>(initialItemId || null)
  const linked = useContentItem(linkedId, { retry: retryLinkedRead })
  const list = useContentList(filters)
  const outlets = useContentOutlets()
  const { me, nameOf } = useInjectAssignees()
  const { alerts } = useStaffAlerts()
  const alertItemIds = useMemo(
    () => new Set(alerts.flatMap(alert => alert.contentId === null ? [] : [alert.contentId])),
    [alerts],
  )

  // Re-render when a channel registers its editor after the shell mounted.
  useSyncExternalStore(
    subscribeContentKindEditors,
    contentKindEditorsVersion,
    contentKindEditorsVersion,
  )

  const items = list.data ?? []
  const previewItem = previewId === null ? undefined : items.find(item => item.id === previewId)

  // Only a read made since arriving opens the editor: a cached copy could carry an old version.
  const linkedItem = linkedId !== null && linked.isFetchedAfterMount && !linked.isError
    ? linked.data
    : undefined
  useEffect(() => {
    if (linkedItem === undefined) return
    setLinkedId(null)
    if (canControl) setView({ name: 'editor', kind: linkedItem.kind, item: linkedItem })
    else setPreviewId(linkedItem.id)
  }, [linkedItem, canControl])
  const linkedMissing = isNotFound(linked.error)

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (!canControl || view.name !== 'list') return
    if (event.key.toLowerCase() !== 'n' || event.ctrlKey || event.metaKey || event.altKey) return
    const target = event.target
    if (target instanceof HTMLElement && target.closest('input, select, textarea, [contenteditable="true"]')) return
    const first = event.currentTarget.querySelector<HTMLButtonElement>('[data-testid^="new-kind-"]:not(:disabled)')
    if (first) {
      event.preventDefault()
      first.focus()
    }
  }

  const openEditor = (kind: ContentKind, item: ChannelContentStaffDto | null): void => {
    setNotice('')
    setLinkedId(null)
    setView({ name: 'editor', kind, item })
  }

  return (
    <Box
      data-testid="content-authoring-shell"
      onKeyDown={onKeyDown}
      sx={{ display: 'flex', flexDirection: 'column', gap: 2, p: 2, maxWidth: 1100, mx: 'auto', width: '100%' }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, flexWrap: 'wrap' }}>
        <Box component="h1" sx={{ m: 0, fontSize: 22, fontWeight: 800 }}>Channel content</Box>
        {!canControl ? (
          <Box
            component="span"
            data-testid="view-only-note"
            sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75, fontSize: 12, fontWeight: 700, border: '1px solid', borderColor: 'divider', borderRadius: '999px', px: 1 }}
          >
            <FontAwesomeIcon icon={faEye} aria-hidden="true" />
            View only
            <Box component="span" sx={{ position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' }}>
              {`. ${CHANNEL_CONTENT_WRITERS}`}
            </Box>
          </Box>
        ) : null}
        <Box sx={{ flex: 1 }} />
        {canControl ? (
          <Box
            data-testid="shortcut-hints"
            sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75, fontSize: 12, color: 'text.secondary' }}
          >
            <FontAwesomeIcon icon={faKeyboard} aria-hidden="true" />
            {view.name === 'list' ? (
              <>
                <Box component="kbd" sx={KEY_SX}>N</Box>
                <span>New content</span>
              </>
            ) : (
              <span>Save the draft with the shortcut shown beside Save draft</span>
            )}
          </Box>
        ) : null}
      </Box>

      <Box role="status" aria-live="polite" data-testid="content-notice" sx={{ fontSize: 13, minHeight: notice === '' ? 0 : undefined }}>
        {notice}
      </Box>

      {linkedId !== null && linked.isError ? (
        <Box role="alert" data-testid="content-linked-error" sx={{ fontSize: 14, fontWeight: 600 }}>
          {linkedMissing
            ? 'Content item not found in this exercise.'
            : 'That item could not be loaded. Reload the page to try again.'}
        </Box>
      ) : linkedId !== null ? (
        <Box role="status" data-testid="content-linked-loading" sx={{ fontSize: 13 }}>
          Opening the item…
        </Box>
      ) : null}

      {view.name === 'editor' ? (
        <ContentEditorView
          // A different item (or a new draft) is a fresh editor, never a recycled one.
          key={view.item?.id ?? `new-${view.kind}`}
          kind={view.kind}
          initialItem={view.item}
          firstScheduleTime={view.firstScheduleTime}
          startingZone={view.startingZone}
          outlets={outlets.data ?? []}
          canControl={canControl}
          onBack={() => setView({ name: 'list' })}
          onNotice={setNotice}
        />
      ) : (
        <>
          {canControl ? (
            <Box role="group" aria-label="New content" data-testid="new-group" sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'center' }}>
              {CONTENT_KINDS.filter(isContentKindOffered).map(kind => (
                hasContentKindEditor(kind) ? (
                  <ContentButton
                    key={kind}
                    kind="primary"
                    icon={faPlus}
                    label={`New ${KIND_LABELS[kind].toLowerCase()}`}
                    testId={`new-kind-${kind}`}
                    onClick={() => openEditor(kind, null)}
                  />
                ) : (
                  <ContentButton
                    key={kind}
                    label={`${KIND_LABELS[kind]}: No editor for this kind`}
                    disabled
                    testId={`new-kind-${kind}`}
                    onClick={() => undefined}
                  />
                )
              ))}
            </Box>
          ) : null}

          {previewId !== null ? (
            <ContentPreviewPane
              itemId={previewId}
              version={previewItem?.version ?? 0}
              onClose={() => setPreviewId(null)}
            />
          ) : null}

          <ContentList
            items={items}
            outlets={outlets.data ?? []}
            filters={filters}
            onFiltersChange={setFilters}
            hasEditor={hasContentKindEditor}
            canControl={canControl}
            me={me}
            nameOf={nameOf}
            onOpen={item => openEditor(item.kind, item)}
            onPreview={item => {
              setLinkedId(null)
              setPreviewId(item.id)
            }}
            loading={list.isPending}
            failed={list.isError}
            limit={CONTENT_LIST_LIMIT}
            alertItemIds={alertItemIds}
          />
        </>
      )}
    </Box>
  )
}
