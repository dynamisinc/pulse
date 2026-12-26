/**
 * features/controller/content/NavigationGuard.tsx
 * ---------------------------------------------------------------------------
 * Keeps the editor's text from being lost by leaving the page (story 17, final review M2). STAFF
 * world. Two layers, both driven by one `active` flag (the draft is dirty, saving, refused or in
 * conflict, or a revise draft is held):
 *
 *   - `useLeaveWarning(active)` (in `useLeaveGuards.ts`): a `beforeunload` handler, so closing the
 *     tab / reloading / typing another address asks the browser's own "Leave site?" question.
 *   - `<NavigationGuard />`: a router BLOCKER for in-app navigation (the sidebar, a link, sign-out
 *     that navigates, an exercise switch). A blocked navigation first tries to save (`flush`, only
 *     for a create / edit draft); if that succeeds it simply proceeds, otherwise it asks the same
 *     "Leave without saving?" question the Back button asks. `useBlocker` needs a DATA router
 *     (`createBrowserRouter`, which the app uses), so the shell mounts this component only when
 *     one is present (`useInDataRouter`, in `useLeaveGuards.ts`); a bare `<MemoryRouter>` in a
 *     test simply has no guard.
 *
 * The planner's settings page mounts it too, with `allowSamePath` (its sections are `?section=`).
 */

import { useEffect, useState } from 'react'
import { useBlocker } from 'react-router-dom'
import { faTrash } from '@fortawesome/free-solid-svg-icons'
import { SimpleConfirmDialog } from './SimpleConfirmDialog'

export interface NavigationGuardProps {
  /** Block navigation while true. */
  readonly active: boolean
  /** Saves first (a create / edit draft); `null` when there is nothing to save, only to discard. */
  readonly flush: (() => Promise<boolean>) | null
  /** Why the changes would be lost, in the confirmation's words. */
  readonly why: string
  /** Throws the pending changes away (called just before a confirmed navigation proceeds). */
  readonly onDiscard: () => void
  /** Let a navigation that stays on this path (a `?section=` change) through unasked. */
  readonly allowSamePath?: boolean
}

export function NavigationGuard({ active, flush, why, onDiscard, allowSamePath = false }: NavigationGuardProps) {
  const blocker = useBlocker(({ currentLocation, nextLocation }) =>
    active && !(allowSamePath && currentLocation.pathname === nextLocation.pathname))
  const [asking, setAsking] = useState(false)
  const blocked = blocker.state === 'blocked'

  useEffect(() => {
    if (!blocked) return undefined
    if (flush === null) {
      setAsking(true)
      return undefined
    }
    let cancelled = false
    void flush().then(saved => {
      if (cancelled) return
      if (saved) blocker.proceed()
      else setAsking(true)
    })
    return () => { cancelled = true }
    // `blocker` changes identity with its state; `blocked` is the trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blocked])

  if (!blocked || !asking) return null
  return (
    <SimpleConfirmDialog
      testId="leave-dialog"
      title="Leave without saving?"
      icon={faTrash}
      confirmLabel="Discard changes"
      destructive
      onClose={() => {
        setAsking(false)
        blocker.reset()
      }}
      onConfirm={async () => {
        onDiscard()
        setAsking(false)
        blocker.proceed()
      }}
    >
      {why} Leaving now discards them.
    </SimpleConfirmDialog>
  )
}
