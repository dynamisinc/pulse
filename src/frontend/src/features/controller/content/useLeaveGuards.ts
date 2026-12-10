/**
 * features/controller/content/useLeaveGuards.ts
 * ---------------------------------------------------------------------------
 * The two small hooks behind `NavigationGuard.tsx` (story 17 final review M2), in their own file so
 * the guard file exports only a component. STAFF world, no UI.
 */

import { useContext, useEffect } from 'react'
import { UNSAFE_DataRouterContext } from 'react-router-dom'

/** Whether a data router (the only kind `useBlocker` works in) is above this component. */
export function useInDataRouter(): boolean {
  return useContext(UNSAFE_DataRouterContext) !== null
}

/** Asks the browser to confirm leaving the page (tab close, reload) while `active`. */
export function useLeaveWarning(active: boolean): void {
  useEffect(() => {
    if (!active) return undefined
    const warn = (event: BeforeUnloadEvent): void => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [active])
}
