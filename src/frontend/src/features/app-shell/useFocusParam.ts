/**
 * features/app-shell/useFocusParam.ts
 * ---------------------------------------------------------------------------
 * `?focus=<element id>` on a staff path puts keyboard focus on that element, so a link such as
 * Readiness's "Set the schedule" lands on the field to fill in and not only on its page (#1121).
 *
 * The target is often not there yet: the surface is lazy and its data loads after it. So the hook
 * waits for the element to appear, visible and enabled, and gives up quietly after
 * {@link GIVE_UP_AFTER_MS} (the person is still on the right page). The parameter is removed once
 * used, so a reload or Back does not pull focus again.
 *
 * Staff world only: the participant tree never reads the location.
 */

import { useEffect } from 'react'
import { useSearchParams } from 'react-router-dom'

export const FOCUS_QUERY_PARAM = 'focus'

const GIVE_UP_AFTER_MS = 10_000

function tryFocus(id: string): boolean {
  const target = document.getElementById(id)
  // A section that is not selected stays mounted but hidden; a form that is loading is disabled.
  if (target === null || target.closest('[hidden]') !== null || target.matches(':disabled')) {
    return false
  }
  // A heading or a region takes focus only with a tabindex.
  if (target.tabIndex < 0 && !target.hasAttribute('tabindex')) target.tabIndex = -1
  target.focus()
  return document.activeElement === target
}

export function useFocusParam(): void {
  const [searchParams, setSearchParams] = useSearchParams()
  const id = searchParams.get(FOCUS_QUERY_PARAM)

  useEffect(() => {
    if (id === null) return
    let observer: MutationObserver | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const stop = () => {
      observer?.disconnect()
      clearTimeout(timer)
    }
    const finish = () => {
      stop()
      setSearchParams(previous => {
        const next = new URLSearchParams(previous)
        next.delete(FOCUS_QUERY_PARAM)
        return next
      }, { replace: true })
    }
    if (tryFocus(id)) {
      finish()
      return
    }
    observer = new MutationObserver(() => {
      if (tryFocus(id)) finish()
    })
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['disabled', 'hidden', 'id'],
    })
    timer = setTimeout(finish, GIVE_UP_AFTER_MS)
    return stop
    // `setSearchParams` changes identity with the URL; only a new target restarts the wait.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])
}
