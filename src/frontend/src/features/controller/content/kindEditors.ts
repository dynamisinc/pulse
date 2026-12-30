/**
 * features/controller/content/kindEditors.ts
 * ---------------------------------------------------------------------------
 * THE EDITOR SLOT (channels-foundation story 17, FC-8): `registerContentKindEditor`. A channel
 * (the news article editor, the warning product form) fills the authoring shell's editor slot for
 * ONE content kind by registering a React component here, from its own folder, as a module side
 * effect of its import. The shell owns everything around the editor (outlet, featured rank,
 * background tag, autosave, version conflicts, server validation, publish / schedule / revise /
 * retract, preview); the editor owns only the kind's own fields. So a channel story stays
 * editor-only. See `README.md` in this folder for the full contract and an example.
 *
 * STAFF world, no UI here. An editor is staff chrome: COBRA components + FontAwesome only. Its
 * preview of what participants will see is the shell's job (the "Preview as participant"
 * pane), never the editor's.
 *
 * REGISTRATION RULES
 *  - One editor per kind. A second, DIFFERENT component for the same kind throws (a dev-time
 *    error, like `registerSkinTokens`); re-registering the SAME component is a no-op, so HMR and
 *    a module imported twice are harmless.
 *  - A kind with no registered editor shows a disabled "No editor for this kind" row in the
 *    shell's New menu and on its list rows: never a
 *    crash (`getContentKindEditor` returns `undefined`).
 *  - `ownsDeliveryOptions: true` (weather): the editor carries its own `delivery` block in the
 *    payload (FC-7a), so the shell HIDES the generic "Raise alert / Post from @outlet" block in the
 *    publish and schedule dialogs and sends NO `PublishOptions` on the call. What the server then
 *    does is `PublishOptionsResolver`'s first-non-null rule: (1) options on the call (none here),
 *    (2) the options PERSISTED on the item at an earlier schedule, (3) the kind descriptor's
 *    `ResolvePublishOptions(item)` (which reads the payload `delivery` block), (4) none. So the
 *    payload block applies only while nothing is persisted: a persisted schedule-time option set
 *    wins over a payload edited later. (Note for the story-16 and weather owners; the
 *    server is unchanged here.)
 *  - `isReadyToPublish` lets a kind veto Publish / Schedule with a message BEFORE the dialog opens.
 *  - VALIDATION MESSAGES CARRY NO FIELD KEYS. The staff API answers a refused save with a flat list
 *    of readable messages; `ContentValidation.messages` is exactly that list. An editor shows them
 *    together near the top of its form and cannot attach one to an input.
 */

import type { ComponentType } from 'react'
import type {
  ChannelContentStaffDto,
  ContentKind,
  ContentWriteRequest,
  JsonObject,
  PublishAlertOptions,
} from '@/features/channels/contract'
import type { StaffOutletDto } from './types'

/**
 * The fields an editor may change: every `ContentWriteRequest` field EXCEPT the ones the shell owns
 * (`kind` is fixed for the draft; `version` is the concurrency token, maintained by the shell;
 * `outletId`, `featuredRank`, `background` and the `external*` pair are edited by the shell's own
 * controls, though an editor may READ them from `draft`).
 */
export type ContentEditableFields = Omit<
  ContentWriteRequest,
  'kind' | 'version' | 'outletId' | 'featuredRank' | 'background' | 'scheduledScenarioTime'
  | 'externalSource' | 'externalRef'
>

/**
 * 'create'  a brand new draft (not yet saved);
 * 'edit'    a saved draft or scheduled item (autosaves, nothing publishes);
 * 'revise'  a PUBLISHED item: edits are held locally and sent only by the shell's Revise dialog
 *           (never autosaved: a published item changes only through an explicit, labelled revise).
 */
export type ContentEditorMode = 'create' | 'edit' | 'revise'

/** Where the draft stands against the server. */
export type ContentSaveState = 'idle' | 'dirty' | 'saving' | 'saved' | 'error' | 'conflict'

/** The server's refusal of the last save, as readable messages (the API has no per-field keys). */
export interface ContentValidation {
  /** Every refusal message of the last failed save; empty when there is none. */
  readonly messages: readonly string[]
}

/**
 * What a NEW draft opened from a link asks to start on. Only an editor that knows the value's
 * meaning reads it (weather); the others ignore it.
 */
export interface NewDraftStart {
  /**
   * A zone slug from the URL. UNTRUSTED: use it only if it is in the editor's own exercise-scoped
   * list, never fetch by it, never show it otherwise.
   */
  readonly zone: string
  /**
   * Call when the editor knows whether it can use the value, or when the controller chooses for
   * themselves. Only the first call counts, and only then is `seed` run. What it returns fills the
   * draft WITHOUT marking it changed (opening a link saves nothing), unless the controller has
   * already edited or saved, when it is an ordinary change. No `seed`: dropped.
   */
  readonly settle: (seed?: () => Partial<ContentEditableFields> | undefined) => void
}

/** What the shell passes the registered editor component. */
export interface ContentKindEditorProps {
  readonly kind: ContentKind
  readonly mode: ContentEditorMode
  /**
   * The working copy: a COMPLETE write body. Controlled: render from it and report edits with
   * `onChange`. It always carries the current `version`.
   */
  readonly draft: ContentWriteRequest
  /** The item as last read from the server; `null` while a new draft has never been saved. */
  readonly item: ChannelContentStaffDto | null
  /** The draft's outlet (name, handle, skin); `null` until outlets load or none is chosen. */
  readonly outlet: StaffOutletDto | null
  /**
   * Changes ONLY when the shell replaces the draft wholesale (a reload, an adopt after a
   * publish / revise / feature, a conflict overwrite), never for an ordinary `onChange` or a
   * save's version advance. A rich-text editor re-initialises its content when this changes and
   * treats every other `draft` change as the echo of its own edit.
   */
  readonly draftEpoch: number
  /** Merges a partial change into the draft. Marks the draft dirty and schedules the autosave. */
  readonly onChange: (patch: Partial<ContentEditableFields>) => void
  /**
   * Convenience for the kind's payload: replaces `draft.payload`. Same as `onChange({ payload })`.
   */
  readonly onPayloadChange: (payload: JsonObject) => void
  /** Saves now (flushes the autosave). Never publishes. Resolves once the save settles. */
  readonly onSave: () => Promise<void>
  readonly saveState: ContentSaveState
  /** The server's validation messages for the last failed save. Show them near the form's top. */
  readonly validation: ContentValidation
  /**
   * True when the viewer may not edit (a retracted item, a role without write access, or an open
   * version CONFLICT, until it is resolved). The editor must render its fields read-only (or as
   * text) and omit its own mutating
   * controls: absent, not disabled.
   */
  readonly readOnly: boolean
  /** Whether this kind registered `ownsDeliveryOptions` (it manages its own `delivery` payload). */
  readonly ownsDeliveryOptions: boolean
  /**
   * Sets the draft's outlet (the shell owns `outletId`, so `onChange` cannot). Present for every
   * editor; only a kind that registered `ownsOutlet` (the release: its outlet follows the org)
   * should call it. Marks the draft dirty and schedules the autosave like `onChange`.
   */
  readonly onOutletChange?: (outletId: string) => void
  /** Present only on a new draft opened from a link, until the editor settles it. */
  readonly newDraftStart?: NewDraftStart
}

export type ContentKindEditorComponent = ComponentType<ContentKindEditorProps>

export interface RegisterContentKindEditorOptions {
  /**
   * The kind manages its own alert / paired-post `delivery` block in its payload (weather, FC-7a).
   * The shell then hides the generic delivery block and sends no `PublishOptions`.
   */
  readonly ownsDeliveryOptions?: boolean
  /**
   * The kind chooses the item's outlet itself (the release: filed under the chosen org's newsroom,
   * press-room story 13). The shell then shows the outlet as text instead of its own select, starts
   * a new draft with NO outlet (so nothing is created until the editor has set one), and passes the
   * editor `onOutletChange`.
   */
  readonly ownsOutlet?: boolean
  /**
   * For a kind that `ownsOutlet`: the name of the channel's standard outlet when the kind needs it
   * and the exercise has none, else `null` (the release: its newsrooms hang under The Wire Room).
   * The shell then offers a new draft the one-click "add the standard outlet" notice, which it
   * otherwise shows only for a kind whose channel has no outlet at all. Gets the channel's outlets.
   */
  readonly missingStandardOutlet?: (channelOutlets: readonly StaffOutletDto[]) => string | null
  /**
   * The kind's `DefaultAlertMapping` as a SUGGESTION for the publish dialog's "Raise alert" block
   * (D4-010 / FC-7a). The funnel never raises an alert from it; the dialog only pre-fills from it,
   * and the alert stays unchecked. Mirror the server descriptor's `SuggestAlert(item)`; the staff
   * API does not expose it, so a channel that wants the suggestion supplies it here.
   */
  readonly suggestAlert?: (item: ChannelContentStaffDto) => Pick<PublishAlertOptions, 'severity'> | null
  /**
   * Checked by the shell (on the working copy, after it is saved) before it opens Publish or
   * Schedule. When `ready` is false the dialog does not open and `message` is shown instead.
   */
  readonly isReadyToPublish?: (draft: ContentWriteRequest) => ContentReadiness
}

/** The answer of `isReadyToPublish`. */
export interface ContentReadiness {
  readonly ready: boolean
  /** Why it is not ready, in words a controller can act on. */
  readonly message?: string
}

export interface RegisteredContentKindEditor {
  readonly kind: ContentKind
  readonly component: ContentKindEditorComponent
  readonly ownsDeliveryOptions: boolean
  readonly ownsOutlet: boolean
  readonly missingStandardOutlet: RegisterContentKindEditorOptions['missingStandardOutlet']
  readonly suggestAlert: RegisterContentKindEditorOptions['suggestAlert']
  readonly isReadyToPublish: RegisterContentKindEditorOptions['isReadyToPublish']
}

const registry = new Map<ContentKind, RegisteredContentKindEditor>()
const listeners = new Set<() => void>()
let version = 0

function notify(): void {
  version += 1
  for (const listener of Array.from(listeners)) listener()
}

/**
 * Registers the editor for `kind`. Call at module top level from the channel's own folder.
 * A second, different component for the same kind throws; the same component again is a no-op.
 */
export function registerContentKindEditor(
  kind: ContentKind,
  component: ContentKindEditorComponent,
  options: RegisterContentKindEditorOptions = {},
): void {
  const existing = registry.get(kind)
  if (existing) {
    if (existing.component === component) return
    throw new Error(`A content editor is already registered for kind "${kind}".`)
  }
  registry.set(kind, {
    kind,
    component,
    ownsDeliveryOptions: options.ownsDeliveryOptions === true,
    ownsOutlet: options.ownsOutlet === true,
    missingStandardOutlet: options.missingStandardOutlet,
    suggestAlert: options.suggestAlert,
    isReadyToPublish: options.isReadyToPublish,
  })
  notify()
}

/**
 * The registered editor for `kind`, or `undefined` (the shell then shows "No
 * editor for this kind").
 */
export function getContentKindEditor(kind: ContentKind): RegisteredContentKindEditor | undefined {
  return registry.get(kind)
}

/** Whether `kind` has an editor. */
export function hasContentKindEditor(kind: ContentKind): boolean {
  return registry.has(kind)
}

/** Subscribes to registrations (for `useSyncExternalStore`). Returns an unsubscribe. */
export function subscribeContentKindEditors(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** A snapshot token that changes whenever a registration happens. */
export function contentKindEditorsVersion(): number {
  return version
}

/** TEST-ONLY: empties the registry so a suite starts clean. */
export function resetContentKindEditorsForTests(): void {
  registry.clear()
  notify()
}
