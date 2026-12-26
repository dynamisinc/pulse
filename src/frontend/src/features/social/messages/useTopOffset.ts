/**
 * features/social/messages/useTopOffset.ts
 * ---------------------------------------------------------------------------
 * Publishes how far down the document the Messages page starts as `--dm-top`, so
 * the page can fill exactly the rest of the viewport. What sits above it (the
 * EXERCISE banner, the alert bar, the shell's own rows) varies and is not all
 * published as CSS variables, so it is measured. Re-measured when the document
 * changes size.
 */

import { useCallback } from 'react'

export function useTopOffset(): (element: HTMLElement | null) => (() => void) | undefined {
  return useCallback((element: HTMLElement | null) => {
    if (element === null) return undefined
    const measure = () => {
      const top = Math.round(element.getBoundingClientRect().top + window.scrollY)
      element.style.setProperty('--dm-top', `${top}px`)
    }
    measure()
    window.addEventListener('resize', measure)
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure)
    observer?.observe(document.body)
    return () => {
      window.removeEventListener('resize', measure)
      observer?.disconnect()
    }
  }, [])
}
