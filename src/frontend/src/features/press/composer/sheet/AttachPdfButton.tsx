/**
 * features/press/composer/sheet/AttachPdfButton.tsx
 * ---------------------------------------------------------------------------
 * The quiet "Attach a PDF" affordance under the body (press-room story 07; PRS-002, NFR-001).
 * A real, keyboard-operable BUTTON ("Choose a PDF"; "Attach a PDF" on a phone) that opens the
 * file chooser through a visually hidden file input; on a desktop the whole strip is also a
 * drop target. It picks; it never uploads or publishes (the parent decides), and it holds no
 * file state. `inputRef` lets the Replace action reuse the same input.
 *
 * World: participant. CSS Module, FontAwesome, no COBRA, no MUI.
 */

import { useState, type ChangeEvent, type DragEvent, type RefObject } from 'react'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faPaperclip } from '@fortawesome/free-solid-svg-icons'
import { useCssMediaQuery } from '@/core/hooks/useCssMediaQuery'
import styles from './sheet.module.css'

export interface AttachPdfButtonProps {
  readonly onPick: (file: File) => void
  readonly inputRef: RefObject<HTMLInputElement | null>
  readonly buttonRef?: RefObject<HTMLButtonElement | null>
  readonly disabled?: boolean
}

export function AttachPdfButton(
  { onPick, inputRef, buttonRef, disabled = false }: AttachPdfButtonProps,
) {
  const [dragging, setDragging] = useState(false)
  // A phone says "Attach a PDF"; a wider screen says "Choose a PDF" and offers the drop hint.
  const narrow = useCssMediaQuery('(max-width: 639px)')

  const onChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    // Reset so choosing the same file again still fires `change`.
    event.target.value = ''
    if (file !== undefined) onPick(file)
  }

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setDragging(false)
    if (disabled) return
    const file = event.dataTransfer.files[0]
    if (file !== undefined) onPick(file)
  }

  return (
    <div
      className={styles.attachArea}
      data-dragging={dragging}
      data-testid="attach-area"
      onDragOver={event => {
        event.preventDefault()
        if (!disabled) setDragging(true)
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
    >
      <button
        ref={buttonRef}
        type="button"
        className={styles.pill}
        disabled={disabled}
        onClick={() => inputRef.current?.click()}
      >
        <FontAwesomeIcon icon={faPaperclip} aria-hidden="true" />
        {narrow ? 'Attach a PDF' : 'Choose a PDF'}
      </button>
      {narrow
        ? null
        : (
          <span className={styles.dropHint}>
            Optional. Attach a PDF to download, or drop one here.
          </span>
        )}
      <input
        ref={inputRef}
        type="file"
        accept="application/pdf,.pdf"
        className={styles.fileInput}
        tabIndex={-1}
        aria-hidden="true"
        data-testid="pdf-input"
        disabled={disabled}
        onChange={onChange}
      />
    </div>
  )
}
