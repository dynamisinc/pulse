/**
 * features/controller/directMessages/draftStore.ts
 * ---------------------------------------------------------------------------
 * What a controller has typed and not yet had confirmed, per conversation id (or `'new'`). It
 * outlives the send box, so leaving a conversation loses neither the text, the chosen persona nor
 * an attempt's `clientMessageId`: sending again after an unconfirmed send is replayed by the
 * server, never duplicated. A confirmed send clears the text it sent (not text changed since) and
 * forgets that id only. Held by the panel, so it goes with the page and with an exercise switch.
 */

import { useCallback, useState, useSyncExternalStore } from 'react'

export const NEW_MESSAGE_DRAFT = 'new'

export interface SendDraft {
  readonly body: string
  readonly senderPersonaId?: string
  readonly recipientPersonaId?: string
  /**
   * The `clientMessageId` of every unconfirmed attempt, by {@link attemptKey}: going back to
   * earlier text reuses its id.
   */
  readonly attempts?: Readonly<Record<string, string>>
  readonly sending?: boolean
  readonly error?: string
}

const EMPTY: SendDraft = { body: '' }

/** What makes one attempt the same message as another. */
export function attemptKey(
  senderPersonaId: string | undefined,
  recipientPersonaId: string | undefined,
  body: string,
): string {
  return JSON.stringify([senderPersonaId, recipientPersonaId, body])
}

export interface DraftStore {
  get: (key: string) => SendDraft
  patch: (key: string, change: Partial<SendDraft>) => void
  delete: (key: string) => void
  subscribe: (listener: () => void) => () => void
}

function createDraftStore(): DraftStore {
  const drafts = new Map<string, SendDraft>()
  const listeners = new Set<() => void>()
  const emit = () => listeners.forEach(listener => listener())
  return {
    get: key => drafts.get(key) ?? EMPTY,
    patch: (key, change) => {
      drafts.set(key, { ...(drafts.get(key) ?? EMPTY), ...change })
      emit()
    },
    delete: key => {
      drafts.delete(key)
      emit()
    },
    subscribe: listener => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

export function useDraftStore(): DraftStore {
  const [store] = useState(createDraftStore)
  return store
}

export function useDraft(store: DraftStore, key: string): SendDraft {
  const read = useCallback(() => store.get(key), [store, key])
  return useSyncExternalStore(store.subscribe, read)
}
