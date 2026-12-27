/**
 * features/controller/directMessages/draftStore.ts
 * ---------------------------------------------------------------------------
 * What a controller has typed and not yet had confirmed, per conversation id (or `'new'`). It
 * outlives the send box, so leaving a conversation loses neither the text, the chosen persona nor
 * the attempt's `clientMessageId`: sending again after an unconfirmed send is replayed by the
 * server, never duplicated. A confirmed send deletes the entry. Held by the panel, so it goes
 * with the page and with an exercise switch.
 */

import { useCallback, useState, useSyncExternalStore } from 'react'

export const NEW_MESSAGE_DRAFT = 'new'

export interface SendDraft {
  readonly body: string
  readonly senderPersonaId?: string
  readonly recipientPersonaId?: string
  /** The last attempt: its id is reused while sender, recipient and text are unchanged. */
  readonly attempt?: { readonly key: string, readonly id: string }
  readonly sending?: boolean
  readonly error?: string
}

const EMPTY: SendDraft = { body: '' }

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
