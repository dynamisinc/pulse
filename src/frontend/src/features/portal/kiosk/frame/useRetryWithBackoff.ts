/**
 * features/portal/kiosk/frame/useRetryWithBackoff.ts
 * A display has no Try again button (story 18, #782): while the first load is failing, retry by
 * itself, 5 s doubling to 60 s. `failureCount` (React Query's `errorUpdateCount`) schedules the
 * next one: a retry that fails at once can be batched so `failing` never visibly drops. The delay
 * resets only once there is something to show. World: participant (display).
 */
import { useEffect, useRef } from 'react'

export const KIOSK_RETRY_FIRST_MS = 5_000
export const KIOSK_RETRY_MAX_MS = 60_000

export function useRetryWithBackoff(
  failing: boolean,
  succeeded: boolean,
  failureCount: number,
  retry: () => unknown,
): void {
  const attempts = useRef(0)
  const retryRef = useRef(retry)
  useEffect(() => {
    retryRef.current = retry
  })

  useEffect(() => {
    if (succeeded) attempts.current = 0
  }, [succeeded])

  useEffect(() => {
    if (!failing) return undefined
    const delay = Math.min(KIOSK_RETRY_FIRST_MS * 2 ** attempts.current, KIOSK_RETRY_MAX_MS)
    const timer = setTimeout(() => {
      attempts.current += 1
      void retryRef.current()
    }, delay)
    return () => clearTimeout(timer)
  }, [failing, failureCount])
}
