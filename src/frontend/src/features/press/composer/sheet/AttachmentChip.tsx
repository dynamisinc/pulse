/**
 * features/press/composer/sheet/AttachmentChip.tsx
 * ---------------------------------------------------------------------------
 * The attached PDF as a CHIP on the sheet (press-room story 07; PRS-002, Q-03): the file name,
 * its size, `Replace` and `Remove`. A PDF is a download-only attachment: there is no page
 * rendering, no page count and no headline suggestion here, and attaching never publishes.
 * While a file uploads the same row shows a progress bar (text percentage, not colour alone).
 *
 * World: participant. CSS Module, FontAwesome, no COBRA, no MUI.
 */

import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faFilePdf } from '@fortawesome/free-solid-svg-icons'
import { formatBytes } from './draftModel'
import styles from './sheet.module.css'

export interface AttachmentChipProps {
  readonly fileName: string
  readonly sizeBytes: number
  readonly onReplace: () => void
  readonly onRemove: () => void
  readonly disabled?: boolean
}

export function AttachmentChip(
  { fileName, sizeBytes, onReplace, onRemove, disabled = false }: AttachmentChipProps,
) {
  return (
    <div className={styles.attachment} role="group" aria-label={`Attached PDF ${fileName}`} data-testid="attachment-chip">
      <FontAwesomeIcon icon={faFilePdf} aria-hidden="true" />
      <span className={styles.kicker}>Attachment</span>
      <span className={styles.fileName}>{fileName}</span>
      <span className={styles.fileSize}>{formatBytes(sizeBytes)}</span>
      {disabled
        ? null
        : (
          <span className={styles.attachmentActions}>
            <button type="button" className={styles.linkButton} onClick={onReplace}>
              Replace<span className={styles.srOnly}>{` ${fileName}`}</span>
            </button>
            <button type="button" className={styles.linkButton} onClick={onRemove}>
              Remove<span className={styles.srOnly}>{` ${fileName}`}</span>
            </button>
          </span>
        )}
    </div>
  )
}
