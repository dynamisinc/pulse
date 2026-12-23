/**
 * features/press/composer/sheet/useUploadGate.ts
 * ---------------------------------------------------------------------------
 * Which attach areas have an upload in flight (press-room story 08). `flush()` saves only what
 * is already on the sheet, so a release made while a file is still uploading would go out
 * WITHOUT it (or, during Replace, with the old one). Each attach area reports itself busy the
 * moment it starts and idle the moment it settles; publishing is refused while any is busy.
 *
 * `isUploading()` reads a ref, so a check made just before a request sees the present, not the
 * last render.
 *
 * World: participant. No UI.
 */

import { useCallback, useMemo, useRef, useState } from 'react'

export type UploadOwner = 'pdf' | 'image'

export interface UploadGate {
  readonly uploading: boolean
  isUploading(): boolean
  report(owner: UploadOwner, busy: boolean): void
}

export function useUploadGate(): UploadGate {
  const owners = useRef(new Set<UploadOwner>())
  const [uploading, setUploading] = useState(false)
  const isUploading = useCallback(() => owners.current.size > 0, [])
  const report = useCallback((owner: UploadOwner, busy: boolean) => {
    if (busy) owners.current.add(owner)
    else owners.current.delete(owner)
    setUploading(owners.current.size > 0)
  }, [])
  return useMemo(() => ({ uploading, isUploading, report }), [uploading, isUploading, report])
}
