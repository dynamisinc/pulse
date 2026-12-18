/**
 * features/controller/content/contentInjectSeam.ts
 * ---------------------------------------------------------------------------
 * THE SEAM for "Add to inject queue" (story 17 AC "Attach to inject"; the server half is story 16,
 * content injects, NOT built yet). STAFF world, no UI.
 *
 * Story 16 will give `POST /api/injects` a `content` kind (with a `contentItemId`) and persist the
 * item's `PublishOptionsJson` on attach. Until it lands there is NO backend call to make, and this
 * file does not invent one: the attach handler is simply NOT registered, so the shell shows no
 * "Add to inject queue" control (absent, not a button that fails).
 *
 * WHEN STORY 16 LANDS, wire it in ONE place: call `registerContentInjectAttach(handler)` (from the
 * injects service module, as a side effect of its import) with a handler that creates the `content`
 * inject. Nothing else in this folder changes: the shell's control, the dialog (planned minute and
 * assignee) and the tests already exist behind `useContentInjectAttach()`.
 */

import { useSyncExternalStore } from 'react'

/** What the attach dialog collects. */
export interface AttachContentToInjectInput {
  readonly contentItemId: string
  /** Planned minute (T+N), or `undefined` for none. */
  readonly plannedMinute?: number
  /** The assigned staff user, or `null` / `undefined` for unassigned. */
  readonly assigneeId?: string | null
}

/** Creates the `content` inject. Rejects with a readable `Error` on refusal. */
export type ContentInjectAttachHandler = (input: AttachContentToInjectInput) => Promise<void>

let handler: ContentInjectAttachHandler | null = null
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of Array.from(listeners)) listener()
}

/** Story 16's one call: registers the handler that creates a `content` inject. */
export function registerContentInjectAttach(next: ContentInjectAttachHandler): void {
  handler = next
  emit()
}

/** TEST-ONLY: removes the handler. */
export function clearContentInjectAttachForTests(): void {
  handler = null
  emit()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** The registered handler, or `null` while story 16 has not landed (the control is then absent). */
export function useContentInjectAttach(): ContentInjectAttachHandler | null {
  return useSyncExternalStore(subscribe, () => handler, () => handler)
}
