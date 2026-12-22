/**
 * features/press/composer/sheet/PdfAttachment.tsx
 * ---------------------------------------------------------------------------
 * The sheet's PDF attachment area (press-room story 07; PRS-002): composes the picker, the
 * upload and the chip.
 *
 *   no document  -> `AttachPdfButton` ("Attach a PDF")
 *   uploading    -> a progress row (percentage text) with Cancel
 *   a document   -> `AttachmentChip` (file name, size, Replace, Remove)
 *   refused      -> a readable reason (from the data layer: too large, not a PDF, active
 *                   content), never a raw status; the prior attachment, if any, stays
 *
 * Upload is `POST /api/press/documents` through `usePressDocumentUpload`. NOTHING publishes
 * as a result of an attach: this only reports the stamped document through `onChange`, and
 * `onAnnounce` feeds the composer's live region ("Attaching ...", "Attached ...", the reason).
 * Removing or replacing keeps focus on a sensible control.
 *
 * World: participant. CSS Module, FontAwesome, no COBRA, no MUI.
 */

import { isPageIdentityCurrent } from '@/core/auth/tokenStore'
import { IDENTITY_CHANGED_NOTE } from './identityNote'
import { useCallback, useEffect, useRef, useState } from 'react'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faTriangleExclamation } from '@fortawesome/free-solid-svg-icons'
import type { ReleaseDocumentDto } from '../../contract'
import { usePressDocumentUpload } from '../../data'
import { AttachmentChip } from './AttachmentChip'
import { AttachPdfButton } from './AttachPdfButton'
import styles from './sheet.module.css'

export interface PdfAttachmentProps {
  readonly document: ReleaseDocumentDto | null
  readonly onChange: (document: ReleaseDocumentDto | null) => void
  readonly onAnnounce: (text: string) => void
  readonly disabled?: boolean
  /** True from the start of an upload until it settles, is cancelled or the area unmounts. */
  readonly onBusyChange?: (busy: boolean) => void
  /** The synchronous lock: `disabled` only catches up with the next commit. */
  readonly isLocked?: () => boolean
}

export function PdfAttachment(
  { document, onChange, onAnnounce, disabled = false, onBusyChange, isLocked }: PdfAttachmentProps,
) {
  const upload = usePressDocumentUpload()
  const inputRef = useRef<HTMLInputElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const focusButton = useRef(false)
  const [refusal, setRefusal] = useState<string | null>(null)
  const [uploadingName, setUploadingName] = useState<string | null>(null)
  // Read when an upload SETTLES, which may be long after the render that started it.
  const disabledRef = useRef(disabled)
  const busyRef = useRef(onBusyChange)
  const lockedRef = useRef(isLocked)
  useEffect(() => {
    disabledRef.current = disabled
    lockedRef.current = isLocked
    busyRef.current = onBusyChange
  })
  useEffect(() => () => busyRef.current?.(false), [])

  useEffect(() => {
    if (focusButton.current && document === null && uploadingName === null) {
      focusButton.current = false
      buttonRef.current?.focus()
    }
  })

  const pick = useCallback((file: File) => {
    setRefusal(null)
    if (!isPageIdentityCurrent()) {
      setRefusal(IDENTITY_CHANGED_NOTE)
      onAnnounce(IDENTITY_CHANGED_NOTE)
      return
    }
    setUploadingName(file.name)
    busyRef.current?.(true)
    onAnnounce(`Attaching ${file.name}.`)
    upload.start(file).then(
      attached => {
        setUploadingName(null)
        busyRef.current?.(false)
        // The sheet locked (published, scheduled, submitted) while this was in flight.
        if (disabledRef.current || lockedRef.current?.() === true) return
        onChange(attached)
        onAnnounce(`Attached ${attached.fileName}. It will not be released until you release the statement.`)
      },
      (failure: unknown) => {
        setUploadingName(null)
        busyRef.current?.(false)
        const code = (failure as { code?: unknown } | null)?.code
        if (code === 'ERR_CANCELED') return
        const message = failure instanceof Error ? failure.message : 'The PDF could not be attached.'
        setRefusal(message)
        onAnnounce(message)
      },
    )
  }, [onAnnounce, onChange, upload])

  const percent = Math.round(upload.progress * 100)

  return (
    <div data-testid="pdf-attachment">
      {uploadingName !== null
        ? (
          <div className={styles.attachment} role="group" aria-label="Uploading PDF">
            <span className={styles.fileName}>{uploadingName}</span>
            <span className={styles.fileSize}>{`Uploading ${percent}%`}</span>
            <progress className={styles.progress} max={100} value={percent} aria-label={`Uploading ${uploadingName}`} />
            <button
              type="button"
              className={styles.linkButton}
              onClick={() => {
                upload.cancel()
                setUploadingName(null)
                busyRef.current?.(false)
              }}
            >
              Cancel
            </button>
          </div>
        )
        : document !== null
          ? (
            <>
              <AttachmentChip
                fileName={document.fileName}
                sizeBytes={document.sizeBytes}
                disabled={disabled}
                onReplace={() => inputRef.current?.click()}
                onRemove={() => {
                  focusButton.current = true
                  onChange(null)
                  onAnnounce(`Removed ${document.fileName}.`)
                }}
              />
              {/* Replace reuses one hidden input; no button is shown while a file is attached. */}
              <input
                ref={inputRef}
                type="file"
                accept="application/pdf,.pdf"
                className={styles.fileInput}
                tabIndex={-1}
                aria-hidden="true"
                data-testid="pdf-input"
                onChange={event => {
                  const file = event.target.files?.[0]
                  event.target.value = ''
                  if (file !== undefined) pick(file)
                }}
              />
            </>
          )
          : (
            <AttachPdfButton
              onPick={pick}
              inputRef={inputRef}
              buttonRef={buttonRef}
              disabled={disabled}
            />
          )}
      {refusal !== null
        ? (
          <p className={styles.uploadError} data-testid="pdf-refusal">
            <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden="true" />
            <span>{refusal}</span>
          </p>
        )
        : null}
    </div>
  )
}
