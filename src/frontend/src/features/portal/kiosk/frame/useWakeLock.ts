/**
 * features/portal/kiosk/frame/useWakeLock.ts
 * Best-effort "keep the screen on" (story 18, #782): feature-detected `navigator.wakeLock`,
 * re-acquired when the page becomes visible again (the browser drops it when hidden), released on
 * unmount. A refusal is ignored. World: participant (display).
 */
import { useEffect } from 'react'

export function useWakeLock(): void {
  useEffect(() => {
    if (!('wakeLock' in navigator) || !navigator.wakeLock) return undefined
    const wakeLock = navigator.wakeLock
    let disposed = false
    let pending = false
    let sentinel: WakeLockSentinel | null = null

    const release = (held: WakeLockSentinel) => {
      void held.release().catch(() => undefined)
    }
    const acquire = async () => {
      if (pending || document.visibilityState !== 'visible') return
      if (sentinel !== null && !sentinel.released) return
      pending = true
      try {
        const held = await wakeLock.request('screen')
        if (disposed) release(held)
        else sentinel = held
      } catch {
        // Not allowed (battery saver, permissions policy): the screen's own settings apply.
      } finally {
        pending = false
      }
    }
    const onVisibility = () => { void acquire() }

    document.addEventListener('visibilitychange', onVisibility)
    void acquire()
    return () => {
      disposed = true
      document.removeEventListener('visibilitychange', onVisibility)
      if (sentinel !== null) release(sentinel)
    }
  }, [])
}
