/**
 * features/staff/hooks/useSwitchUnconfirmedNotice.ts
 * ---------------------------------------------------------------------------
 * After an AMBIGUOUS exercise-switch failure (a 5xx or no answer: the switch may or may not have
 * landed) `useSetActiveExercise` sets a one-shot `sessionStorage` flag and reloads the console,
 * so boot re-reads the server's truth. The reload would otherwise hide that the outcome is
 * unknown, so the staff header mounts this hook: on mount it reads AND clears the flag and, if
 * it was set, shows a toast once.
 *
 * Consume-then-clear makes it once-only even under StrictMode's double effect or several header
 * mounts. STAFF world only (react-toastify's container is mounted by `App.tsx`).
 */
import { useEffect } from 'react'
import { toast } from 'react-toastify'
import { consumeSwitchUnconfirmedFlag, SWITCH_UNCONFIRMED_MESSAGE } from './useSetActiveExercise'

export function useSwitchUnconfirmedNotice(): void {
  useEffect(() => {
    if (consumeSwitchUnconfirmedFlag()) toast.warn(SWITCH_UNCONFIRMED_MESSAGE)
  }, [])
}
