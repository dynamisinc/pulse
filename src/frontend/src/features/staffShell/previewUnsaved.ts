/**
 * features/staffShell/previewUnsaved.ts
 * ---------------------------------------------------------------------------
 * How a staff surface tells "Preview as participant" that it holds unsaved
 * input (exercise-portal story 24). The preview shows SAVED settings only, so
 * while anything reports here the strip says the changes are not included.
 *
 * A surface calls `useReportUnsavedInput(dirty)`; `PreviewSwap`, which keeps the
 * surface mounted behind the preview, counts the holds. Outside a swap the call
 * does nothing. World: staff. No UI.
 */

import { createContext, useContext, useEffect } from 'react'

/** Takes one "unsaved" hold and returns its release. */
export type HoldUnsavedInput = () => () => void

export const UnsavedInputContext = createContext<HoldUnsavedInput | null>(null)

/** Reports the calling surface's unsaved input while `dirty` is true. */
export function useReportUnsavedInput(dirty: boolean): void {
  const hold = useContext(UnsavedInputContext)
  useEffect(() => (dirty && hold !== null ? hold() : undefined), [dirty, hold])
}
