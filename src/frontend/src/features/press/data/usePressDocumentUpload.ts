/**
 * features/press/data/usePressDocumentUpload.ts
 * ---------------------------------------------------------------------------
 * A small state machine around ONE in-flight PDF upload
 * (`POST /api/press/documents`), the twin of `core/media`'s `useMediaUpload`
 * for the document kind. `start(file)` resolves with `{ mediaId, fileName,
 * sizeBytes }`; it also REJECTS on failure (so a caller that awaits can react)
 * in addition to recording `state` / `error` (a readable, in-fiction sentence,
 * never a raw status). Starting a second upload aborts the first; an abort is a
 * choice, not an error; unmounting aborts and never sets state late.
 *
 * World: participant (data only). No UI.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReleaseDocumentDto } from '../contract'
import { uploadPressDocument } from './pressApi'

export type DocumentUploadState = 'idle' | 'uploading' | 'done' | 'error'

export interface UsePressDocumentUploadResult {
  start(file: File): Promise<ReleaseDocumentDto>
  readonly state: DocumentUploadState
  readonly progress: number
  readonly error?: string
  cancel(): void
}

function isCanceled(error: unknown): boolean {
  const e = error as { code?: unknown, name?: unknown } | null
  return e?.code === 'ERR_CANCELED' || e?.name === 'AbortError' || e?.name === 'CanceledError'
}

export function usePressDocumentUpload(): UsePressDocumentUploadResult {
  const [state, setState] = useState<DocumentUploadState>('idle')
  const [progress, setProgress] = useState(0)
  const [error, setError] = useState<string | undefined>(undefined)
  const controllerRef = useRef<AbortController | null>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      controllerRef.current?.abort()
    }
  }, [])

  const cancel = useCallback(() => {
    controllerRef.current?.abort()
    controllerRef.current = null
    setState('idle')
    setProgress(0)
    setError(undefined)
  }, [])

  const start = useCallback(async (file: File): Promise<ReleaseDocumentDto> => {
    controllerRef.current?.abort()
    const controller = new AbortController()
    controllerRef.current = controller
    const current = () => controllerRef.current === controller && mountedRef.current
    setState('uploading')
    setProgress(0)
    setError(undefined)
    try {
      const document = await uploadPressDocument(file, {
        signal: controller.signal,
        onProgress: fraction => { if (current()) setProgress(fraction) },
      })
      if (current()) {
        setProgress(1)
        setState('done')
      }
      return document
    } catch (failure) {
      if (current()) {
        if (isCanceled(failure)) {
          setState('idle')
          setProgress(0)
        } else {
          setState('error')
          setError(failure instanceof Error ? failure.message : 'The PDF could not be attached.')
        }
      }
      throw failure
    }
  }, [])

  return error === undefined
    ? { start, state, progress, cancel }
    : { start, state, progress, error, cancel }
}
