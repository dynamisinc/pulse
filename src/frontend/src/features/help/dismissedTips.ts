/**
 * Which welcome cards were closed on this browser (#964). Kept in browser storage only. When storage is
 * blocked, a closed card comes back on the next load.
 */

import { useSyncExternalStore } from 'react'

const PREFIX = 'pulse:dismissed:'
const closed = new Set<string>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function isDismissed(id: string): boolean {
  if (closed.has(id)) return true
  try {
    return window.localStorage.getItem(PREFIX + id) === '1'
  } catch {
    return false
  }
}

export function dismissTip(id: string): void {
  closed.add(id)
  try {
    window.localStorage.setItem(PREFIX + id, '1')
  } catch {
    // Closed until the next load.
  }
  listeners.forEach(listener => listener())
}

/** Brings back every card closed on this browser. */
export function showTipsAgain(): void {
  closed.clear()
  try {
    Object.keys(window.localStorage)
      .filter(key => key.startsWith(PREFIX))
      .forEach(key => window.localStorage.removeItem(key))
  } catch {
    // Nothing was stored.
  }
  listeners.forEach(listener => listener())
}

export const useTipDismissed = (id: string) => useSyncExternalStore(subscribe, () => isDismissed(id))
